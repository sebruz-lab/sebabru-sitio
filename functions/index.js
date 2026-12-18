const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { getFirestore } = require('firebase-admin/firestore');
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const dnsPromesas = require('dns').promises;

// nodemailer (35 archivos) y google-auth-library (97) se cargaban en el
// arranque en frio de las 31 functions, incluidas las que no mandan un mail
// ni hablan con Google: buscarLugar, que es el typeahead del lugar de
// nacimiento, pagaba los dos para nada.
//
// Estos dos envoltorios los cargan recien cuando alguien los usa de verdad,
// y a proposito mantienen la forma exacta de llamarlos
// (nodemailer.createTransport(...) y new JWT(...)): asi ningun lugar que ya
// los usa tiene que cambiar.
const nodemailer = {
  createTransport: (opciones) => require('nodemailer').createTransport(opciones),
};

// Un constructor que devuelve un objeto reemplaza al this, asi que
// new JWT({...}) entrega un JWT de verdad. Es la unica forma de diferir el
// require sin tocar los dos lugares que lo construyen.
class JWT {
  constructor(opciones) {
    const { JWT: JWTReal } = require('google-auth-library');
    return new JWTReal(opciones);
  }
}
const brevo = require('./brevo');
const mails = require('./mails');

// mercadopago se carga recien cuando hace falta, no al cargar el archivo.
// Los 40 endpoints viven todos aca, asi que buscarLugar pagaba el require de
// mercadopago en cada arranque en frio para nada. Mismo criterio que
// puppeteer en pdfDeCarta y que @googleapis/sheets en getSheetsClient.
let _mp = null;
function mp() {
  if (!_mp) _mp = require('mercadopago');
  return _mp;
}

// Un cliente de Mercado Pago por instancia. Antes se armaba un
// MercadoPagoConfig nuevo en cada llamada (habia cinco repartidos).
let _mpClient = null;
function clienteMP() {
  if (!_mpClient) {
    _mpClient = new (mp().MercadoPagoConfig)({ accessToken: process.env.MP_ACCESS_TOKEN });
  }
  return _mpClient;
}
function preferenciaMP() { return new (mp().Preference)(clienteMP()); }
function pagoMP() { return new (mp().Payment)(clienteMP()); }

const CURSO_URLS = {
  luna:      '/escuela/abierta/luna/',
  identidad: '/escuela/abierta/identidad/',
  tarot:     '/escuela/abierta/tarot/',
  signos:    '/escuela/abierta/signos/',
  casas:     '/escuela/abierta/casas/',
  pluton26:  '/escuela/abierta/pluton26/',
  lilith:    '/escuela/abierta/lilith/',
  linaje:    '/escuela/abierta/linaje/',
  lunas26:   '/escuela/lunas26/',
  quiron:    '/escuela/quiron/',
  'tu-identidad-en-el-cielo': '/tu-identidad-en-el-cielo/',
};

const PRECIOS = {
  luna:      { ars: 60000, usd: 40 },
  // Version grabada. El curso en vivo del mismo nombre es
  // 'tu-identidad-en-el-cielo', mas abajo, y cuesta distinto.
  identidad: { ars: 30000, usd: 20 },
  tarot:     { ars: 80000, usd: 55 },
  signos:    { ars: 60000, usd: 40 },
  casas:     { ars: 60000, usd: 40 },
  pluton26:  { ars: 80000, usd: 55 },
  lilith:    { ars: 80000, usd: 55 },
  'tu-identidad-en-el-cielo': { ars: 40000, usd: 30 },
  linaje:    { ars: 60000, usd: 40 },
  // Una consulta astrologica. Por transferencia tiene un precio propio
  // (arsTransferencia) en vez del 10% de descuento que llevan los cursos.
  consulta:  { ars: 135000, arsTransferencia: 120000, usd: 90 },
};

// Como se llama cada cosa, del lado del servidor.
//
// Agregada el 28/11/2026. Hasta ese dia el nombre lo mandaba el NAVEGADOR en
// cursoNombre, y con eso viajaba al titulo del item en el checkout de Mercado
// Pago, a la descripcion de PayPal, al documento de ordenes_paypal y al
// registro de la compra que se ve en el panel de Finanzas. Estaba acotado a
// 200 caracteres y sin saltos de linea, asi que no era inyeccion -- pero
// quien compraba elegia el texto, y podia dejar escrito en el panel algo como
// "Formacion completa - PAGADO $500.000".
//
// El precio ya salia del servidor desde siempre. Esto es lo mismo para el
// nombre: el cliente manda el cursoId, que es un enum validado contra
// PRECIOS, y el nombre sale de aca.
const CURSO_NOMBRES = {
  luna:      'La Luna en la carta natal',
  identidad: 'Tu identidad en el cielo',
  tarot:     'Tarot — Mazo Rider-Waite',
  signos:    'Signos',
  casas:     'Casas y ascendentes',
  pluton26:  'Plutón y los Nodos Lunares',
  lilith:    'Luna Negra · Lilith en la carta natal',
  linaje:    'Linaje, clan y genealogía a través de las casas',
  lunas26:   'Las lunaciones de 2026',
  quiron:    'Quirón',
  'tu-identidad-en-el-cielo': 'Tu identidad en el cielo',
  consulta:  'Consulta astrológica',
};

// El nombre del servidor si existe; si no, lo que mando el navegador, ya
// saneado. El respaldo esta para que agregar un curso nuevo no rompa su
// checkout por olvidarse una linea -- pero deja dicho en el log que falta.
function nombreDeCurso(cursoId, nombreDelCliente) {
  if (CURSO_NOMBRES[cursoId]) return CURSO_NOMBRES[cursoId];
  functions.logger.warn('Falta el nombre de este curso en CURSO_NOMBRES', { cursoId });
  return nombreDelCliente;
}

// Lo que se paga por aca y no es un curso (una consulta): no hay acceso que
// dar ni codigo que generar, solo avisar que el pago llego. mpWebhook y
// exitoPaypal cortan temprano con estos, y el checkout vuelve a su pagina.
const PRODUCTOS_SIN_ACCESO = new Set(['consulta']);
const VUELTA_PAGO = {
  consulta: { ok: '/consultas/?pago=ok', corte: '/consultas/' },
};

let _db;
function ensureInit() {
  if (_db) return;
  try { admin.app(); } catch (_) { admin.initializeApp(); }
  _db = getFirestore('cursos');
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// El pie de los mails institucionales. Estaba solo en los dos de la compra
// (acceso y codigo) y faltaba en los otros cinco, asi que cada mail parecia
// venir de un lugar distinto. Uno solo para todos.
function pieDeMail() {
  return '<p style="color:#aaa; font-size:0.8em; margin-top:20px;">Seba Bru Astrología · <a href="https://sebabru.com" style="color:#aaa;">sebabru.com</a></p>';
}

// La version en texto plano de un mail armado con parrafos. La tenian dos de
// los siete transaccionales y los otros cinco iban en HTML puro, que entrega
// peor y no se lee en un cliente de solo texto.
//
// Los enlaces se escriben "texto: direccion" a proposito: el replace que
// habia se quedaba con el texto del enlace y tiraba el href, asi que "Elegi
// el dia y la hora" llegaba sin ningun lugar a donde ir.
function textoDeParrafos(parrafos) {
  return parrafos
    .join('\n\n')
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gis, (_, url, texto) => {
      const limpio = texto.replace(/<[^>]+>/g, '').trim();
      return limpio && limpio !== url ? `${limpio}: ${url}` : url;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ');
}

// Limpia texto libre que viene del cliente antes de usarlo en el asunto de
// un email (evita inyeccion de headers via \r\n) o de guardarlo en Firestore.
function sanitizeTexto(str, maxLen) {
  if (typeof str !== 'string') return '';
  return str.replace(/[\r\n]+/g, ' ').trim().slice(0, maxLen);
}

// Origen de la compra: utm_source/medium/campaign y gclid que guarda
// public/origen.js al aterrizar en el sitio (60 dias), mas la pagina de
// llegada y la fecha. Llega del navegador: solo texto corto, campos fijos.
const CAMPOS_ORIGEN = ['source', 'medium', 'campaign', 'gclid', 'landing', 'fecha'];
function sanitizeOrigen(o) {
  if (!o || typeof o !== 'object') return null;
  const out = {};
  for (const k of CAMPOS_ORIGEN) {
    const v = sanitizeTexto(o[k], 200);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}
// Mercado Pago guarda la metadata plana: origen_source, origen_medium...
function origenAMetadata(origen) {
  const m = {};
  if (origen) for (const k of CAMPOS_ORIGEN) if (origen[k]) m[`origen_${k}`] = origen[k];
  return m;
}
function origenDeMetadata(meta) {
  const o = {};
  for (const k of CAMPOS_ORIGEN) if (meta && meta[`origen_${k}`]) o[k] = String(meta[`origen_${k}`]);
  return Object.keys(o).length ? o : null;
}

function datosCompraMP(payment) {
  const meta = payment.metadata || {};
  return {
    tipo: 'curso',
    producto: meta.curso_id || null,
    nombre: meta.curso_nombre || meta.curso_id || null,
    metodo: 'mercadopago',
    monto: payment.transaction_amount ?? null,
    moneda: payment.currency_id || 'ARS',
    email: (meta.user_email || payment.payer?.email || '').toLowerCase() || null,
    regalo: meta.regalo === 'true',
    codigoDescuento: meta.codigo_descuento || null,
    estado: 'pagado',
    pagoId: String(payment.id),
    origen: origenDeMetadata(meta),
  };
}

// Registro de cada compra en "compras" (lo lista /escuela/admin). Es un
// agregado: si falla, el pago sigue su curso igual. create() es idempotente
// por id: el webhook y verificarPagoMP pueden llegar los dos sin duplicar.
async function registrarCompra(id, datos) {
  try {
    await _db.collection('compras').doc(id).create({
      ...datos,
      fecha: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    if (e.code !== 6 /* ALREADY_EXISTS */) {
      functions.logger.error('No se pudo registrar la compra', { id, message: e.message });
    }
    // Sea porque ya estaba (el webhook y verificarPagoMP llegan los dos) o
    // porque fallo, no encolamos el contacto: asi no se duplica el alta.
    return;
  }

  // Una transferencia se declara, no se confirma: queda anotada igual,
  // pero sin fecha de compra, para no contar como ingreso algo que todavia
  // no entro.
  const declarada = datos.estado === 'pendiente' || datos.metodo === 'transferencia';
  await encolarContactoBrevo({
    email: datos.email,
    nombre: datos.nombre || '',
    listas: [datos.tipo === 'libro' ? 'libro'
      : PRODUCTOS_SIN_ACCESO.has(datos.producto) ? 'consultas'
      : 'alumnos'],
    atributos: {
      ORIGEN: 'compra',
      CONSENTIMIENTO: 'relacion-comercial',
      UTM: utmComoTexto(datos.origen),
      PRODUCTO_ULTIMO: `${declarada ? 'pendiente: ' : ''}${datos.nombre || datos.producto || ''}`.slice(0, 200),
      ...(declarada ? {} : { ULTIMA_COMPRA: brevo.fechaBrevo(new Date()) }),
    },
    motivo: 'compra',
  });
}

// Pago de algo que no es un curso: no hay nada que entregar automaticamente,
// asi que se le confirma a la persona que el pago llego y nos avisamos para
// coordinar a mano. Es un agregado: si falla, el pago ya quedo en "compras".
function parrafosPagoSinAcceso(nombreProducto) {
  return [
    `¡Gracias! Ya me llegó tu pago de <strong>${escapeHtml(nombreProducto)}</strong>.`,
    'En los próximos días te escribo para coordinar el día y la hora del encuentro.',
    'Si tenés alguna duda, respondé este mail.',
    'Seba',
  ];
}

async function avisarPagoSinAcceso(transporter, { nombreProducto, email, monto, moneda, metodo }) {
  const importe = monto ? `${moneda || 'ARS'} ${monto}` : 'el importe';
  if (email) {
    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: email,
      subject: `Recibí tu pago — ${nombreProducto}`,
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        ${parrafosPagoSinAcceso(nombreProducto).map((p) => `<p>${p}</p>`).join('')}
        ${pieDeMail()}
      </div>`,
      text: textoDeParrafos(parrafosPagoSinAcceso(nombreProducto)),
    });
  }
  await transporter.sendMail({
    from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
    to: AVISOS_INSCRIPCION,
    subject: `Pago recibido — ${nombreProducto}`,
    html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;">
      <p>Entró un pago de <strong>${escapeHtml(nombreProducto)}</strong> por ${escapeHtml(importe)} (${escapeHtml(metodo)}).</p>
      <p>Mail de quien pagó: ${escapeHtml(email || 'no lo dejó')}. Hay que coordinar el encuentro a mano.</p>
    </div>`,
  });
}

// Un pago entro, se genero el codigo de acceso y no hay a quien mandarselo
// (compra anonima que no dejo mail). Antes esto era solo un logger.warn: el
// pago quedaba cobrado, el acceso sin entregar y nadie se enteraba. El codigo
// existe y es valido, asi que alcanza con que el aviso llegue para poder
// mandarlo a mano cuando la persona reclame.
async function avisarCodigoSinDestino(transporter, { nombreProducto, codigo, pagoId, metodo }) {
  try {
    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: AVISOS_INSCRIPCION,
      subject: `Pago sin mail de destino — ${nombreProducto}`,
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        <p>Entró un pago de <strong>${escapeHtml(nombreProducto)}</strong> por ${escapeHtml(metodo)} y <strong>no quedó ningún mail</strong> al que mandarle el acceso.</p>
        <p>El código de acceso quedó generado: <strong>${escapeHtml(codigo)}</strong> — se canjea en ${process.env.SITE_URL}/canjear</p>
        <p>Pago: ${escapeHtml(String(pagoId))}. Si alguien reclama esta compra, mandale ese código.</p>
      </div>`,
    });
  } catch (e) {
    functions.logger.error('No se pudo avisar del codigo sin destino', { pagoId, message: e.message });
  }
}

const ALLOWED_ORIGINS = [
  'https://sebabru.com',
  'https://sebabru-e5563.web.app',
  'https://sebabru-e5563.firebaseapp.com',
];

function setCors(req, res, methods) {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
  }
  res.set('Access-Control-Allow-Methods', methods);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  // Sin esto, el browser manda un OPTIONS antes de CADA POST, y ese
  // preflight paga su propio viaje a us-central1 (y puede despertar la
  // instancia en frio). Con una hora de cache, el primer envio lo paga y
  // los reintentos y los envios siguientes no.
  res.set('Access-Control-Max-Age', '3600');
}

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

// De donde sale la IP, y es el punto donde se cae todo el rate limiting si
// se elige mal (auditoria del 28/11/2026).
//
// Hasta esa fecha esto tomaba x-forwarded-for[0], el PRIMER elemento, y ese
// lo elige quien pega: mandando un valor distinto en cada pedido, cada uno
// estrenaba contador y los ~25 topes del sitio no frenaban nada -- ni los
// 300 mails/dia de Brevo ni la cuota de Gmail.
//
// La forma del header en ESTE entorno (functions de 1a generacion en
// us-central1) se midio pegandole de verdad y leyendo los logs, porque la
// primera version de este arreglo tomaba el PENULTIMO y tampoco servia.
// Lo que se vio:
//
//   sin mandar nada        xff = "<ip real>"
//   mandando uno           xff = "<lo que invento>,<ip real>"
//   mandando dos           xff = "<invento 1>, <invento 2>,<ip real>"
//
// O sea que la infraestructura de Google AGREGA la IP real al final, y no
// hay ningun elemento despues. **La IP real es el ULTIMO.**
//
// Y req.ip NO sirve: Express con trust proxy devuelve el primero, asi que
// daba 192.0.2.99 cuando eso era justamente lo inventado. El respaldo tiene
// que ser req.socket.remoteAddress, que es la conexion de verdad.
//
// Si algun dia se pone otro proxy adelante (Cloudflare, por ejemplo), el
// ultimo elemento pasa a ser ese proxy y hay que volver a medirlo. La forma
// de medirlo es la de arriba: un logger.info con el header crudo, pegarle
// con y sin x-forwarded-for propio, y leer firebase functions:log.
function ipDelPedido(req) {
  const cadena = req.headers['x-forwarded-for'];
  if (typeof cadena === 'string' && cadena.trim()) {
    const partes = cadena.split(',').map(p => p.trim()).filter(Boolean);
    if (partes.length) return partes[partes.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
}

function claveRateLimit(nombreFuncion, req) {
  const ipCruda = ipDelPedido(req);
  return `${nombreFuncion}_${ipCruda}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 200);
}

// Como se nombra un secreto en un log sin ponerlo en el log.
//
// Un token de invitacion, un codigo de regalo o el token de un enlace son
// credenciales: quien los tiene, entra. Hasta la auditoria del 28/11/2026
// cuatro lineas los escribian enteros en Cloud Logging, donde los lee
// cualquiera con acceso al proyecto y donde quedan por la retencion que
// tenga configurada el log, no por la vida del token. Lo que hace falta de
// un log es poder seguir un caso y cruzar dos lineas; para eso alcanza una
// huella estable.
function huella(valor) {
  if (!valor) return '';
  return crypto.createHash('sha256').update(String(valor)).digest('hex').slice(0, 10);
}

// El mail verificado, para los canjes. Agregado el 28/11/2026.
//
// El agujero era este: activarInvitacion, canjearRegalo, reclamarPago y
// activarEnlace identifican a quien canjea por context.auth.token.email, y
// la invitacion guarda a quien va dirigida en emailDestino. Como el sitio
// crea cuentas con contrasena y nunca mandaba el mail de verificacion,
// cualquiera podia registrarse con la direccion a la que se mando una
// invitacion -- antes que su dueña -- y quedarse con el curso que pago otra
// persona. En el padron habia 17 invitaciones sin canjear el dia de la
// auditoria.
//
// No se aplica a registrarInteres: ahi no hay nada de valor para robar, y
// rechazar a alguien que deja su interes es perder un dato por nada (ver el
// criterio de "nunca perder un dato que alguien dejo").
// El codigo es 'failed-precondition' a proposito, y no 'permission-denied':
// la pantalla de canje ya usa permission-denied para "este enlace expiro", y
// con el mismo codigo le diria a alguien que pida un enlace nuevo cuando lo
// unico que le falta es abrir un mail.
function exigirMailVerificado(context) {
  if (context.auth?.token?.email_verified !== true) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Antes de usar este código tenés que confirmar tu dirección de correo. '
      + 'Te mandamos un mail con un enlace: abrilo y volvé a intentar. '
      + 'Si entrás con Google, no hace falta nada de esto.'
    );
  }
}

// Limite simple por IP en una ventana fija, guardado en Firestore.
// No es a prueba de balas (alguien con muchas IPs lo esquiva) pero frena
// el caso real mas probable: un script en loop pegandole a un endpoint
// sin login desde una sola conexion.
// Mira el contador y decide, SIN escribir todavia. Devuelve tambien la
// escritura pendiente en .anotar(), para que quien este apurado la mande
// junto con las otras en vez de esperarla sola.
//
// Antes esto era una transaccion, o sea dos viajes a Firestore en fila
// (abrirla y confirmarla) y los dos antes que cualquier otra cosa. Se cambio
// por una lectura y una escritura separadas, y hay una razon por la que no
// afloja nada:
//
//   - La DECISION no cambia de lugar: se sigue leyendo el contador y
//     rechazando antes de aceptar un envio. Eso es lo que importa.
//   - El contador sigue siendo exacto, porque increment() es atomico del
//     lado de Firestore.
//   - Lo unico que se pierde es que dos envios simultaneos pueden decidir
//     sobre el mismo numero. Con un limite de 10 envios cada 10 minutos por
//     IP, errarle por uno no significa nada: no es un control de acceso, es
//     un freno al abuso.
// opciones.clave      -> reemplaza la clave por IP (la usa el tope por
//                        direccion de mail, que cuenta por destinatario y no
//                        por conexion). Cuando viene, NO se toca req._intentos:
//                        ese numero significa "envios desde esta IP" y
//                        registrarInscripcion decide con el.
// opciones.ventanaMs  -> una ventana distinta de los 10 minutos de siempre.
async function mirarRitmo(nombreFuncion, req, maxRequests, opciones = {}) {
  const ventanaMs = opciones.ventanaMs || RATE_LIMIT_WINDOW_MS;
  const porIp = !opciones.clave;
  const ref = _db.collection('rate_limits').doc(opciones.clave || claveRateLimit(nombreFuncion, req));
  const snap = await ref.get();
  const ahora = Date.now();

  // El contador queda tambien en el req para quien lo necesite:
  // registrarInscripcion decide con esto si pide captcha.
  if (!snap.exists || (ahora - snap.data().windowStart) > ventanaMs) {
    if (porIp) req._intentos = 1;
    return { ok: true, anotar: () => ref.set({ windowStart: ahora, count: 1 }) };
  }

  const cuantos = snap.data().count;
  if (cuantos >= maxRequests) {
    if (porIp) req._intentos = cuantos;
    // No se anota nada: el envio se rechaza y no cuenta.
    return { ok: false, anotar: () => Promise.resolve() };
  }

  if (porIp) req._intentos = cuantos + 1;
  return { ok: true, anotar: () => ref.update({ count: admin.firestore.FieldValue.increment(1) }) };
}

// La forma de siempre, para los siete endpoints donde 150 ms no cambian nada.
// A proposito no se toca su firma: la usan desde los webhooks de pago hasta
// el buscador de lugares. El cuarto argumento es opcional y nadie de los
// viejos lo pasa.
async function checkRateLimit(nombreFuncion, req, maxRequests, opciones = {}) {
  const ritmo = await mirarRitmo(nombreFuncion, req, maxRequests, opciones);
  await ritmo.anotar();
  return ritmo.ok;
}

// Verifica la firma x-signature que Mercado Pago manda en cada webhook,
// usando el "secreto de firma" configurado en el panel de MP (Developers ->
// Tu integracion -> Webhooks). Si MP_WEBHOOK_SECRET no esta configurado
// todavia, no bloquea nada (se loguea un aviso) -- el estado del pago se
// reconfirma igual contra la API de MP mas abajo en mpWebhook, asi que esto
// es una capa extra, no el unico control.
// Cuanto puede tardar en llegar un webhook de MP antes de darlo por viejo.
// Cinco minutos es holgado para un reintento legitimo de MP y corto para que
// una firma capturada no sirva para siempre.
const MP_FIRMA_VENTANA_MS = 5 * 60 * 1000;

function verificarFirmaMP(req, dataId) {
  // Sin secreto no se verifica nada, y eso lo decide mpWebhook antes de
  // llamar aca (para poder esperar la custodia antes de contestar). Si
  // alguien llama a esta funcion sin secreto cargado, la respuesta es no.
  const secreto = process.env.MP_WEBHOOK_SECRET;
  if (!secreto) return false;

  const firmaHeader = req.headers['x-signature'] || '';
  const requestId = req.headers['x-request-id'] || '';
  const partes = Object.fromEntries(
    firmaHeader.split(',').map(p => p.trim().split('=').map(s => s.trim()))
  );
  const { ts, v1 } = partes;
  if (!ts || !v1) return false;

  // Anti-replay. El ts entra en el manifest, asi que esta firmado y no se
  // puede mover sin romper la firma -- pero hasta la auditoria del
  // 28/11/2026 nadie lo comparaba con el reloj, y una firma valida
  // capturada servia para siempre. Lo que acota el dano es la idempotencia
  // de pagos_procesados; esto cierra la puerta antes.
  const tsMs = Number(ts) > 1e12 ? Number(ts) : Number(ts) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > MP_FIRMA_VENTANA_MS) {
    functions.logger.warn('mpWebhook: firma fuera de la ventana de tiempo', { ip: ipHasheada(req) });
    return false;
  }

  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const esperado = crypto.createHmac('sha256', secreto).update(manifest).digest('hex');

  try {
    return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(v1));
  } catch (_) {
    return false; // longitudes distintas -> timingSafeEqual tira, no es valida
  }
}

// Verifica un token de Cloudflare Turnstile contra siteverify y devuelve un
// veredicto, no un si/no. La diferencia importa: el rechazo tapaba seis
// situaciones distintas y cuatro eran fallas NUESTRAS o de Cloudflare
// (siteverify caido, el fetch sin corte, un remoteip que no coincide, un
// token reusado al reintentar). Las cuatro terminaban en "No pudimos
// verificar que no sos un robot", que la persona no puede arreglar de
// ninguna manera, y se perdia el alta.
//
// Los cuatro estados:
//
//   ok         -> Cloudflare dijo que si, o la falla es nuestra o de ellos y
//                 no hay motivo para hacersela pagar a quien se suscribe.
//   rechazado  -> la unica senal confiable de token forjado.
//   sin_token  -> no se pudo juzgar: no hubo token (el captcha bloqueado por
//                 una extension, o el corte de 15 segundos del front) o
//                 Cloudflare contesto algo que no distingue un humano de un
//                 bot. NO es un rechazo: quien llama decide, y suscribir lo
//                 manda al carril con confirmacion.
//   sin_config -> falta el secreto o Cloudflare lo rechaza. Tambien va al
//                 carril con confirmacion, nunca al libre: un deploy con una
//                 variable mal cargada no puede convertir esto en un endpoint
//                 abierto que da de alta y manda mail. Eso ya se decidio una
//                 vez y sigue valiendo; lo que cambia es que ahora hay un
//                 carril intermedio y no hace falta cerrarle la puerta a
//                 todo el mundo para estar a salvo.
//
// Devuelve { estado, codigos, ms }. Los codigos son los error-codes de
// Cloudflare tal cual: hasta ahora se tiraban a la basura, y eran justo lo
// unico que permitia saber por que estaba fallando.
async function evaluarTurnstile(token, req) {
  const arranque = Date.now();
  const listo = (estado, codigos) => ({ estado, codigos: codigos || [], ms: Date.now() - arranque });

  const secreto = process.env.TURNSTILE_SECRET_KEY;
  if (!secreto) {
    if (process.env.FUNCTIONS_EMULATOR) {
      functions.logger.warn('TURNSTILE_SECRET_KEY no configurado: captcha sin verificar (emulador).');
      return listo('ok');
    }
    functions.logger.error('TURNSTILE_SECRET_KEY no configurado en produccion: las suscripciones pasan al carril con confirmacion y los demas formularios quedan cerrados.');
    return listo('sin_config', ['missing-input-secret']);
  }
  if (!token) return listo('sin_token', ['missing-input-response']);

  let data;
  try {
    // A proposito NO se manda remoteip. Es opcional, y Cloudflare no
    // devuelve un codigo distinto cuando la IP no coincide: un desajuste
    // (una red movil que rota, IPv6 contra IPv4) se ve exactamente igual que
    // un token forjado. Mientras se mandara, invalid-input-response no
    // servia como senal de bot — y es la unica senal de bot que queda en
    // todo el sistema. Sacarlo es lo que le devuelve el significado.
    //
    // El corte de 5 segundos tampoco estaba: un siteverify colgado colgaba
    // la function entera y la persona miraba "Enviando..." hasta que el
    // runtime la cortaba. dominioRecibeCorreo ya se cuidaba con su
    // Promise.race de 1,5 s; aca faltaba el equivalente.
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: secreto, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      functions.logger.error('siteverify contesto ' + resp.status + ': se deja pasar.');
      return listo('ok', ['http-' + resp.status]);
    }
    data = await resp.json();
  } catch (e) {
    // Red caida, el corte de 5 segundos, o una respuesta que no es JSON
    // porque Cloudflare devolvio una pagina de error. Nada de eso lo causo
    // quien esta del otro lado del formulario.
    functions.logger.error('No se pudo verificar el captcha, se deja pasar:', e.name + ' ' + e.message);
    return listo('ok', ['sin-respuesta']);
  }

  if (data.success === true) return listo('ok');

  const codigos = Array.isArray(data['error-codes']) ? data['error-codes'] : [];

  if (codigos.includes('invalid-input-secret') || codigos.includes('missing-input-secret')) {
    functions.logger.error('Cloudflare rechaza TURNSTILE_SECRET_KEY: revisar que sea la pareja de la sitekey del sitio.', { codigos });
    return listo('sin_config', codigos);
  }
  if (codigos.includes('bad-request') || codigos.includes('invalid-input-remoteip')) {
    // El pedido lo armamos mal nosotros: no es culpa de la persona.
    functions.logger.error('siteverify dice que el pedido esta mal armado.', { codigos });
    return listo('ok', codigos);
  }
  if (codigos.includes('internal-error')) return listo('ok', codigos);
  if (codigos.includes('invalid-input-response')) return listo('rechazado', codigos);

  // timeout-or-duplicate (un token reusado, que es lo que pasa cuando
  // alguien aprieta dos veces), missing-input-response, y cualquier codigo
  // que Cloudflare agregue en el futuro: ninguno distingue un humano de un
  // bot, asi que ninguno alcanza para rechazar a nadie.
  return listo('sin_token', codigos);
}

// La forma de siempre, para los dos endpoints que solo quieren un si/no
// (registrarInscripcion e iniciarAgenda). Es la proyeccion ESTRICTA del
// veredicto: pasa solo 'ok'. O sea que ahi un false ahora tiene tres causas
// distintas, y la unica conducta que les cambia es que una caida de
// Cloudflare dejo de cerrarles el formulario.
async function verificarTurnstile(token, req) {
  return (await evaluarTurnstile(token, req)).estado === 'ok';
}

// -------------------------------------------------------
// Mailing (Brevo). El alta de un contacto NO se hace en linea desde una
// compra ni desde una inscripcion: se deja un pedido en "brevo_contactos" y
// lo levanta el trigger sincronizarContactoBrevo. Dos razones:
//
//  1. Si Brevo esta caido o lento, el cobro y la inscripcion siguen igual.
//  2. En un onRequest no se puede dejar una promesa sin await: la instancia
//     se congela despues del res.send() y la llamada queda a medias o se
//     ejecuta en la invocacion siguiente. La cola lo resuelve bien, y es el
//     mismo patron que ya usamos con envios_carta.
//
// Encolar es un add() a Firestore y va siempre dentro de un try/catch que
// solo loguea: tampoco el encolado puede romper nada.
async function encolarContactoBrevo(datos) {
  if (!datos || !datos.email) return;
  try {
    // El id, si viene, nombra el documento y no se guarda adentro. Sirve
    // para que un trigger con retry no encole el alta dos veces: ver
    // encolarMail en mails.js, que hace lo mismo y por lo mismo.
    const { id, ...resto } = datos;
    const destino = id
      ? _db.collection('brevo_contactos').doc(String(id))
      : _db.collection('brevo_contactos').doc();
    await destino.set({
      ...resto,
      email: String(datos.email).trim().toLowerCase(),
      creado: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (error) {
    functions.logger.error('No se pudo encolar el contacto para el mailing:', error.message);
  }
}

// -------------------------------------------------------
// Custodia: que no se pierda ningun dato que alguien dejo.
//
// Todo el sitio valida primero y guarda al final, asi que historicamente cada
// rechazo tiraba lo que la persona habia escrito: diez campos de un formulario
// de consulta, una direccion de envio con el libro ya pagado, un DNI para un
// titulo. La persona veia un error y del otro lado no quedaba nada — ni
// siquiera para escribirle y pedirle que lo repita.
//
// custodiar() es la red. Donde antes habia un return con un error seco, ahora
// el dato se guarda igual en "datos_sin_procesar" y Seba lo carga a mano.
//
// Reglas, las mismas que encolarContactoBrevo y encolarMail: NUNCA tira. Si
// falla la custodia se loguea y el flujo sigue — una red de seguridad que
// rompe lo que venia a proteger es peor que no tenerla.
// -------------------------------------------------------

const CUSTODIA_DIAS = 90;

// El tope es lo que mantiene la bandeja legible. Sin el, un script apuntando
// al endpoint la llena de basura, Seba deja de leerla, y entonces no sirve
// para nada el dia que caiga algo de verdad.
const TOPE_CUSTODIA_IP_DIA = 20;
const VENTANA_CUSTODIA_MS = 24 * 60 * 60 * 1000;

// Cada cuanto se repite el aviso del mismo motivo. Mismo criterio que
// avisarGeoNamesCaido: el error se repite en cada pedido hasta que se arregla,
// y no queremos un mail por intento. La plata es la excepcion y avisa siempre
// (ver avisarDeCustodia).
const AVISO_CUSTODIA_CADA_MS = 6 * 60 * 60 * 1000;

// Deja los datos en una forma que Firestore acepte: sin undefined, sin
// funciones, con los textos recortados y sin anidar hasta el infinito. Lo que
// llega es un req.body, o sea algo que mando un desconocido.
function datosLimpios(valor, profundidad = 0) {
  if (valor === null || valor === undefined) return null;
  if (profundidad > 4) return '[...]';
  if (typeof valor === 'string') return valor.slice(0, 2000);
  if (typeof valor === 'number' || typeof valor === 'boolean') return valor;
  if (Array.isArray(valor)) return valor.slice(0, 50).map(v => datosLimpios(v, profundidad + 1));
  if (typeof valor === 'object') {
    const salida = {};
    for (const clave of Object.keys(valor).slice(0, 50)) {
      // El honeypot y cualquier cosa que huela a contrasena no se guardan.
      if (/^(hp|password|contrasena|clave|captchaToken)$/i.test(clave)) continue;
      salida[String(clave).slice(0, 100)] = datosLimpios(valor[clave], profundidad + 1);
    }
    return salida;
  }
  return null;
}

// El aviso de que algo cayo en la bandeja. Copia el patron de
// avisarGeoNamesCaido: una transaccion contra "avisos" decide si toca avisar,
// asi dos instancias en paralelo no mandan dos mails.
async function avisarDeCustodia({ id, endpoint, motivo, contacto, ventanaMs, sinFirestore }) {
  try {
    // ventanaMs 0 = avisar siempre. Es lo que corresponde cuando hay plata
    // cobrada: dos pagos sin entregar son dos problemas distintos, y juntarlos
    // en un solo aviso cada seis horas esconde el segundo.
    if (ventanaMs > 0) {
      const ref = _db.collection('avisos').doc(`custodia-${motivo}`);
      const puedeAvisar = await _db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const ahora = Date.now();
        if (snap.exists && (ahora - (snap.data().ultimo || 0)) < ventanaMs) return false;
        tx.set(ref, { ultimo: ahora, mensaje: `${endpoint}: ${motivo}`, codigo: null });
        return true;
      });
      if (!puedeAvisar) return;
    }

    await mails.encolarMail(_db, {
      para: AVISOS_INSCRIPCION,
      asunto: `Quedó un dato sin procesar (${endpoint})`,
      motivo: `custodia:${motivo}`,
      // El id del documento como id del mail: si esto se reintenta, reescribe
      // el mismo documento en vez de encolar un segundo aviso.
      id: `custodia-${id}`,
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        <p>Alguien dejó sus datos en <strong>${escapeHtml(endpoint)}</strong> y el
        pedido no se pudo completar, así que quedaron guardados en vez de perderse.</p>
        <p>Motivo: <strong>${escapeHtml(motivo)}</strong><br>
        Contacto: ${escapeHtml(contacto?.nombre || 'sin nombre')} &lt;${escapeHtml(contacto?.email || 'sin mail')}&gt;</p>
        ${sinFirestore
          ? `<p><strong>Ojo: esta vez no se pudo guardar en Firestore</strong>, así que
             en el panel no va a estar. Lo que escribió quedó en la planilla,
             en la pestaña <strong>BITACORA</strong>.</p>`
          : `<p>Están en el panel de la escuela, en la pestaña <strong>Pendientes</strong>,
             con todo lo que escribió para cargarlo a mano. También quedó anotado en la
             pestaña <strong>BITACORA</strong> de la planilla.</p>`}
      </div>`,
    });
  } catch (error) {
    // Avisar es lo secundario: el dato ya esta guardado, que es lo que importa.
    functions.logger.error('No se pudo avisar de un dato en custodia:', error.message);
  }
}

// LA BITACORA: el canal que no depende de Firestore.
//
// Todo lo demas de la red de seguridad vive en Firestore: el dato en
// "datos_sin_procesar", la ventana anti-repeticion en "avisos", y hasta el
// mail de alarma, que se encola en "mails_salientes". O sea que un Firestore
// que no acepta escrituras se lleva los tres de una vez y nadie se entera de
// nada.
//
// Esta fila va a una planilla de Google, por la cuenta de servicio que ya
// usan los formularios. Es otro sistema, con otra autenticacion y otra
// infraestructura: para perder un dato ahora tienen que caerse los dos a la
// vez. Es tambien el unico lugar donde Seba lo puede leer desde el telefono
// sin entrar al panel.
//
// Dos cosas a tener presentes:
//
// 1. ACA VA EL PAYLOAD COMPLETO, por decision de Seba del 25/11/2026, y una
//    planilla NO vence: lo que en "datos_sin_procesar" se borra a los 90 dias
//    por el TTL, aca queda para siempre. Eso incluye DNI, direcciones y datos
//    de nacimiento. Quien tenga acceso a la planilla los tiene. Por eso la
//    planilla sale de su propia variable: mover la bitacora a un archivo con
//    menos gente adentro es cambiar SHEETS_SPREADSHEET_BITACORA, sin deploy.
// 2. porEncabezado en true: la fila 1 es de Seba. Si agrega una columna NOTA
//    o LISTO, no se la pisamos. Mismo criterio que el padron.
const BITACORA_HOJA = 'BITACORA';
const BITACORA_COLUMNAS = [
  'FECHA', 'ENDPOINT', 'MOTIVO', 'GRAVEDAD', 'NOMBRE', 'MAIL',
  'LO QUE ESCRIBIO', 'ID EN FIRESTORE',
];

async function anotarEnBitacora({ endpoint, motivo, gravedad, nombre, email, datos, id }) {
  const spreadsheetId = process.env.SHEETS_SPREADSHEET_BITACORA
    || process.env.SHEETS_SPREADSHEET_ID;
  if (!spreadsheetId) {
    functions.logger.warn('Sin planilla para la bitácora: el dato queda solo en Firestore.');
    return false;
  }

  // El respaldo existe para que la bitacora funcione el primer dia, no para
  // vivir en el. La auditoria del 28/11/2026 encontro que
  // SHEETS_SPREADSHEET_BITACORA nunca se habia cargado, asi que todas las
  // custodias desde el 25/11 fueron a parar a la planilla GENERAL, que es la
  // que tiene mas gente adentro -- y con el payload completo, o sea DNI,
  // direcciones y datos de nacimiento, para siempre, porque una planilla no
  // vence. Es justo lo contrario de lo que dice el punto 1 de arriba.
  //
  // Ahora lo avisa en cada escritura en vez de quedarse callado. Si molesta
  // en los logs, la forma de que se calle es cargar la variable, que es
  // exactamente lo que tiene que pasar.
  if (!process.env.SHEETS_SPREADSHEET_BITACORA) {
    functions.logger.error(
      'SHEETS_SPREADSHEET_BITACORA no esta cargada: la bitacora, con el payload '
      + 'completo (DNI, direcciones, datos de nacimiento), se esta escribiendo en '
      + 'la planilla general y no vence nunca. Cargar la variable en functions/.env.'
    );
  }

  const sheets = getSheetsClient();
  const columnas = await asegurarHojaInscripcion(
    sheets, spreadsheetId, BITACORA_HOJA, BITACORA_COLUMNAS, true,
  );

  // La fila se arma por nombre de columna y no por posicion: si Seba movio
  // las columnas o metio una propia en el medio, cada valor sigue cayendo
  // donde tiene que caer.
  const valor = {
    // hour12:false no es decorativo: en Node (ICU 77) el locale es-AR da
    // reloj de 12 horas SIN AM/PM, asi que las 15:50 se escriben "03:50" y no
    // hay forma de distinguir la tarde de la madrugada. En el navegador el
    // mismo locale da 24 horas, por eso no se nota probando ahi.
    'FECHA': new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Cordoba', hour12: false }),
    'ENDPOINT': String(endpoint || 'desconocido'),
    'MOTIVO': String(motivo || 'sin-motivo'),
    'GRAVEDAD': gravedad === 'grave' ? 'GRAVE' : 'normal',
    'NOMBRE': nombre || '',
    'MAIL': email || '',
    // Una celda de Sheets aguanta 50.000 caracteres y datosLimpios ya acota
    // el payload (2.000 por texto, 50 claves, 4 niveles), asi que entra. El
    // slice es el cinturon: una celda rechazada tiraria la fila entera.
    'LO QUE ESCRIBIO': JSON.stringify(datos || {}).slice(0, 45000),
    'ID EN FIRESTORE': id || '(no se pudo guardar en Firestore)',
  };

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${BITACORA_HOJA}!A1`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [columnas.map(c => valor[c] ?? '')] },
  });
  return true;
}

// gravedad: 'grave'  -> mail al toque, sin agrupar si ademas va avisarSiempre
//                       (plata cobrada, o configuracion nuestra rota)
//           'normal' -> mail agrupado por motivo, y el resumen diario
//
// Desde el 25/11/2026 TODA custodia avisa por mail. Antes solo avisaban las
// graves y el resto esperaba al resumen de la manana siguiente: eso fue
// exactamente lo que dejo a cuatro personas sin suscripcion durante tres
// dias. Lo que evita la inundacion no es callarse, es la ventana
// anti-repeticion por motivo.
//
// avisarSiempre: salta la ventana anti-repeticion. Para la plata.
async function custodiar({ endpoint, motivo, gravedad, datos, contacto, req, avisarSiempre }) {
  const esGrave = gravedad === 'grave';
  const limpio = datosLimpios(datos);
  const email = sanitizeTexto(contacto?.email, 200).toLowerCase();
  const nombre = sanitizeTexto(contacto?.nombre, 200);

  // El tope por IP, que es lo que mantiene la bandeja legible. Si no se puede
  // consultar, se deja pasar: el tope existe para que un script no llene la
  // bandeja de basura, no para tirar el dato de una persona el dia que
  // Firestore no contesta.
  if (req) {
    try {
      const alcanza = await checkRateLimit('custodia', req, TOPE_CUSTODIA_IP_DIA, {
        clave: `custodia_${ipHasheada(req) || 'sin-ip'}`,
        ventanaMs: VENTANA_CUSTODIA_MS,
      });
      if (!alcanza) {
        functions.logger.warn('Tope de custodia por conexión alcanzado: no se guarda.', { endpoint, motivo });
        return null;
      }
    } catch (error) {
      functions.logger.error('No se pudo consultar el tope de custodia, se guarda igual:', error.message);
    }
  }

  // Firestore: el dato completo, con su vencimiento a los 90 dias. Es el que
  // alimenta el panel.
  let id = null;
  try {
    const ahora = Date.now();
    const ref = await _db.collection('datos_sin_procesar').add({
      endpoint: String(endpoint || 'desconocido'),
      motivo: String(motivo || 'sin-motivo'),
      gravedad: esGrave ? 'grave' : 'normal',
      datos: limpio,
      // Repetidos afuera para poder escribirle sin abrir el payload, y para
      // poder buscarlos desde el panel.
      contacto: { email, nombre },
      estado: 'pendiente',
      creado: admin.firestore.FieldValue.serverTimestamp(),
      // Lo borra sola la politica de TTL de Firestore a los 90 dias. Aca hay
      // DNI, direcciones y datos de nacimiento: no pueden quedar para siempre.
      expira: admin.firestore.Timestamp.fromMillis(ahora + CUSTODIA_DIAS * 24 * 60 * 60 * 1000),
      ipHash: req ? ipHasheada(req) : '',
      uaClase: req ? claseDeUa(req) : '',
    });
    id = ref.id;
    functions.logger.info('dato_custodiado', {
      evento: 'dato_custodiado', endpoint, motivo, gravedad: esGrave ? 'grave' : 'normal', id,
    });
  } catch (error) {
    functions.logger.error('No se pudo guardar el dato en Firestore:', error.message, { endpoint, motivo });
  }

  // Los otros dos canales NO cuelgan del anterior: se lanzan igual aunque
  // Firestore haya fallado, que es justo el caso para el que existen. Van en
  // paralelo porque los dos son viajes de red y nadie los esta esperando.
  // allSettled y no all: que uno falle no puede impedir el otro.
  const resultados = await Promise.allSettled([
    anotarEnBitacora({ endpoint, motivo, gravedad, nombre, email, datos: limpio, id }),
    avisarDeCustodia({
      // Sin id de Firestore el mail necesita igual una clave estable para no
      // encolarse dos veces si esto se reintenta.
      id: id || `sin-id-${claveDireccion(email || motivo)}`,
      endpoint, motivo, contacto: { email, nombre },
      ventanaMs: (esGrave && avisarSiempre) ? 0 : AVISO_CUSTODIA_CADA_MS,
      sinFirestore: !id,
    }),
  ]);

  const bitacora = resultados[0].status === 'fulfilled' && resultados[0].value === true;
  if (resultados[0].status === 'rejected') {
    functions.logger.error('No se pudo anotar en la bitácora:', resultados[0].reason?.message, { endpoint, motivo });
  }

  // Queda anotado en el propio documento si el segundo canal funciono. Dos
  // motivos: desde el panel se ve de un vistazo si ese dato esta en un solo
  // lugar o en dos, y sin esto no habia forma de saber que la bitacora andaba
  // sin abrir la planilla a mano. Es diagnostico, asi que si falla no importa.
  if (id) {
    try {
      await _db.collection('datos_sin_procesar').doc(id).update({
        bitacora,
        bitacoraError: resultados[0].status === 'rejected'
          ? String(resultados[0].reason?.message || 'sin detalle').slice(0, 300)
          : null,
      });
    } catch (error) {
      functions.logger.warn('No se pudo anotar el resultado de la bitácora:', error.message);
    }
  }

  // El unico caso que de verdad pierde el dato: los dos canales abajo. Queda
  // en el log con todo lo que escribio la persona, que es el ultimo lugar
  // donde mirar.
  if (!id && !bitacora) {
    functions.logger.error('DATO PERDIDO: fallaron Firestore y la bitácora.', {
      evento: 'dato_perdido', endpoint, motivo, nombre, email, datos: limpio,
    });
  }

  return id;
}

// Los cursos de un usuario como texto, que es lo que entiende Brevo (no
// tiene atributos de tipo lista).
function cursosComoTexto(cursos) {
  return (Array.isArray(cursos) ? cursos : []).join(', ');
}

// El origen de una compra ({utm_source, utm_medium, ...}) resumido en una
// linea, para que entre en el atributo UTM.
function utmComoTexto(origen) {
  if (!origen || typeof origen !== 'object') return '';
  // Solo de donde vino, no la landing ni la fecha: eso ya esta en "compras".
  return ['source', 'medium', 'campaign', 'gclid']
    .map(k => origen[k]).filter(Boolean).join('/').slice(0, 200);
}

async function validarCodigo(codigo, cursoId) {
  if (!codigo) return null;
  const codigoNorm = codigo.toUpperCase();
  if (!CODIGO_VALIDO.test(codigoNorm)) return null;
  const snap = await _db.collection('codigos_descuento').doc(codigoNorm).get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data.activo) return null;
  if (data.expiraEn && data.expiraEn.toDate() < new Date()) return null;
  if (data.maxUsos && data.usos >= data.maxUsos) return null;
  if (data.cursos?.length && !data.cursos.includes(cursoId)) return null;
  return data;
}

// -------------------------------------------------------
// validarDescuento: dice si un codigo existe y cuanto descuenta.
//
// La usa el formulario de inscripcion a las formaciones, que NO cobra en
// linea: ahi el codigo no baja ningun precio solo. Queda anotado en el padron
// y lo aplica Clari al cotizar. Lo que esta funcion da es la confirmacion en
// pantalla de que el codigo que le dieron a la persona es de verdad, antes de
// que mande la inscripcion.
//
// No expone nada nuevo: `codigos_descuento` ya se lee desde el navegador en
// los checkouts (`allow get: if true` en firestore.rules) y listar la
// coleccion sigue siendo solo de admins. Es una function y no una lectura
// directa de Firestore porque el formulario de inscripcion no trae el SDK, y
// sumarlo por un campo opcional serian 100 KB de mas en seis paginas.
//
// Siempre contesta 200 cuando pudo chequear: un codigo que no vale no es un
// error de la persona, y el formulario necesita distinguirlo de "no se pudo
// chequear" para no decirle que su codigo es falso cuando el problema es
// nuestro.
// -------------------------------------------------------
exports.validarDescuento = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  // Aca no hay captcha, asi que sin tope el endpoint seria un probador de
  // codigos a mansalva.
  if (!(await checkRateLimit('validarDescuento', req, 30))) {
    return res.status(429).json({ error: 'probaste_muchos' });
  }

  const codigo = sanitizeTexto(req.query.codigo, 40).toUpperCase();
  const cursoId = sanitizeTexto(req.query.curso, 100);
  if (!codigo) return res.status(400).json({ error: 'falta_codigo' });

  try {
    const datos = await validarCodigo(codigo, cursoId);
    return res.status(200).json(datos
      ? { valido: true, codigo, descuento: datos.descuento }
      : { valido: false, codigo });
  } catch (error) {
    functions.logger.error('Error en validarDescuento:', error);
    return res.status(503).json({ error: 'no_se_pudo' });
  }
});

// -------------------------------------------------------
// obtenerMuestra: expone SOLO el primer video de un curso (la clase
// gratis), sin requerir login. El resto de "cursos/{id}.videos" sigue
// protegido por las reglas de Firestore (solo dueños del curso).
// -------------------------------------------------------
exports.obtenerMuestra = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  // Era el unico endpoint publico sin tope (auditoria del 28/11/2026), y
  // cada llamada es una lectura de Firestore. 60 cada 10 minutos es holgado
  // para alguien mirando la clase gratis y corto para un bucle.
  if (!(await checkRateLimit('obtenerMuestra', req, 60))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const cursoId = String(req.query.curso || '').trim();
  if (!cursoId || !CURSO_URLS[cursoId]) {
    return res.status(400).json({ error: 'Curso inválido.' });
  }

  try {
    const snap = await _db.collection('cursos').doc(cursoId).get();
    const videoId = snap.data()?.videos?.[0] || null;
    if (!videoId) return res.status(404).json({ error: 'Este curso todavía no tiene clase gratis cargada.' });
    return res.status(200).json({ videoId });
  } catch (error) {
    functions.logger.error('Error en obtenerMuestra:', error);
    return res.status(500).json({ error: 'Error al obtener la clase gratis.' });
  }
});

// -------------------------------------------------------
// registrarInteres: marca a un usuario logueado (que todavia no compro)
// como interesado en un curso, porque miro la clase gratis. Sirve para
// segmentar leads: cursos:[] + interesados:[...] = mostro interes pero
// no compro nada todavia.
// -------------------------------------------------------
exports.registrarInteres = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }
  ensureInit();

  const email = (context.auth.token.email || '').toLowerCase().trim();
  if (!email) {
    throw new functions.https.HttpsError('failed-precondition', 'Tu cuenta no tiene un email asociado.');
  }

  const cursoId = String(data?.cursoId || '').trim();
  if (!cursoId || !CURSO_URLS[cursoId]) {
    throw new functions.https.HttpsError('invalid-argument', 'Curso inválido.');
  }

  const ref = _db.collection('usuarios').doc(email);
  const snap = await ref.get();
  if (!snap.exists) {
    await ref.set({
      cursos: [],
      cohorte: '2026',
      fechaRegistro: admin.firestore.FieldValue.serverTimestamp(),
      interesados: [cursoId],
    });
  } else {
    await ref.update({ interesados: admin.firestore.FieldValue.arrayUnion(cursoId) });
  }

  functions.logger.info('Interes registrado', { email, cursoId });
  return { ok: true };
});

// -------------------------------------------------------
// Regalo de cursos: generar y asegurar el codigo de canje
// -------------------------------------------------------

// Codigo corto y legible para compartir (sin I/O/0/1, que se confunden).
function generarCodigoRegalo() {
  const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bloque = () => {
    let s = '';
    for (let i = 0; i < 5; i++) s += ABC[crypto.randomInt(ABC.length)];
    return s;
  };
  return `RG-${bloque()}-${bloque()}`;
}

// Los codigos (regalo y descuento) se usan tal cual como ID de documento de
// Firestore -- sin esto, un codigo con "/" (o vacio, o gigante) puede romper
// la referencia al documento en vez de simplemente "no encontrado".
const CODIGO_VALIDO = /^[A-Z0-9-]{1,40}$/;

// Crea (o recupera, si ya se creo antes para este mismo pago) el codigo de
// regalo asociado a un pago. Idempotente: se puede llamar desde el webhook
// de MP y desde verificarPagoMP para el mismo pago sin generar dos codigos
// ni pisar el estado "usado" de uno ya canjeado.
async function asegurarRegalo(pagoRef, { cursoId, cursoNombre, compradorEmail, origen }) {
  const codigo = await _db.runTransaction(async tx => {
    const snap = await tx.get(pagoRef);
    if (snap.exists && snap.data().codigoRegalo) return snap.data().codigoRegalo;
    const nuevo = generarCodigoRegalo();
    tx.set(pagoRef, { codigoRegalo: nuevo }, { merge: true });
    return nuevo;
  });

  try {
    await _db.collection('regalos').doc(codigo).create({
      cursoId,
      cursoNombre,
      cursoUrl: CURSO_URLS[cursoId] || '/escuela/abierta/',
      compradoPor: compradorEmail,
      origen,
      creadoEn: admin.firestore.FieldValue.serverTimestamp(),
      usado: false,
    });
  } catch (e) {
    // Ya existe (llamada repetida / carrera webhook vs verificarPagoMP): no pisar su estado.
    if (!/already exists/i.test(e.message || '')) throw e;
  }

  return codigo;
}

// Consume un uso del codigo de descuento, una sola vez por pago. El contador
// vive en "codigos_descuento", pero la marca de "este pago ya lo conto" va en
// el mismo doc de "pagos_procesados" que hace de candado del pago: asi el
// webhook y verificarPagoMP pueden llegar los dos, en cualquier orden, y el
// uso se cuenta una sola vez. Antes el incremento colgaba solo del webhook y,
// si ese nunca llegaba (firma mal configurada, MP caido), el cupon no gastaba
// usos y se podia pasar de maxUsos.
async function contarUsoDescuento(pagoRef, codigo) {
  if (!codigo || !CODIGO_VALIDO.test(codigo)) return;
  const codigoRef = _db.collection('codigos_descuento').doc(codigo);
  try {
    await _db.runTransaction(async tx => {
      const pago = await tx.get(pagoRef);
      if (pago.exists && pago.data().cuponContado) return;
      const cupon = await tx.get(codigoRef);
      if (!cupon.exists) {
        functions.logger.warn('Codigo de descuento inexistente al contar el uso', { codigo });
        return;
      }
      tx.update(codigoRef, { usos: admin.firestore.FieldValue.increment(1) });
      tx.set(pagoRef, { cuponContado: true }, { merge: true });
    });
  } catch (e) {
    // Es un agregado contable: si falla, el pago y el acceso siguen su curso.
    functions.logger.error('No se pudo contar el uso del descuento', { codigo, message: e.message });
  }
}

// -------------------------------------------------------
// activarInvitacion: canjear token de invitación server-side
// -------------------------------------------------------
exports.activarInvitacion = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }
  ensureInit();
  exigirMailVerificado(context);

  const { token } = data;
  if (!token || typeof token !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'Token requerido.');
  }

  const userEmail = context.auth.token.email.toLowerCase().trim();
  const invRef = _db.collection('invitaciones').doc(token);

  let inv;
  await _db.runTransaction(async tx => {
    const snap = await tx.get(invRef);
    if (!snap.exists) {
      throw new functions.https.HttpsError('not-found', 'Invitación no encontrada.');
    }
    inv = snap.data();
    if (inv.usado || inv.usada) {
      throw new functions.https.HttpsError('already-exists', 'Esta invitación ya fue utilizada.');
    }

    // Expiración y destinatario se validan ACA ADENTRO, antes de marcarla
    // como usada. Cuando se chequeaban después del update, cualquiera con el
    // token quemaba definitivamente la invitación de quien había pagado: la
    // transacción ya la había consumido y el error llegaba tarde.
    if (inv.expiraEn) {
      const expira = inv.expiraEn.toDate ? inv.expiraEn.toDate() : new Date(inv.expiraEn);
      if (expira < new Date()) {
        throw new functions.https.HttpsError('deadline-exceeded', 'Esta invitación expiró.');
      }
    }

    // El mensaje no nombra la dirección: si no, le confirmaba a cualquiera
    // que tuviera el token a qué mail se le mandó la invitación.
    const destino = (inv.emailDestino || inv.email || '').toLowerCase().trim();
    if (destino && destino !== userEmail) {
      throw new functions.https.HttpsError('permission-denied', 'Esta invitación es para otra persona. Entrá con la cuenta a la que te llegó.');
    }

    tx.update(invRef, {
      usado: true,
      usada: true,
      usadoPor: userEmail,
      usadoEn: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  const cursoId = inv.cursoId || inv.curso;
  if (!cursoId) {
    throw new functions.https.HttpsError('internal', 'Invitación sin curso asociado.');
  }

  await _db.collection('usuarios').doc(userEmail).set(
    { cursos: admin.firestore.FieldValue.arrayUnion(cursoId) },
    { merge: true }
  );

  functions.logger.info('Invitación canjeada', { userEmail, cursoId, token: huella(token) });
  return { cursoId, cursoUrl: inv.cursoUrl || CURSO_URLS[cursoId] || '/escuela/abierta/' };
});

// -------------------------------------------------------
// canjearRegalo: canjear un codigo de regalo y habilitar el curso
// -------------------------------------------------------
exports.canjearRegalo = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }
  ensureInit();
  exigirMailVerificado(context);

  const userEmail = (context.auth.token.email || '').toLowerCase().trim();
  if (!userEmail) {
    throw new functions.https.HttpsError('failed-precondition', 'Tu cuenta no tiene un email asociado.');
  }

  const codigo = String(data?.codigo || '').trim().toUpperCase();
  if (!codigo || !CODIGO_VALIDO.test(codigo)) {
    throw new functions.https.HttpsError('invalid-argument', 'Código requerido.');
  }

  const regaloRef = _db.collection('regalos').doc(codigo);

  const cursoId = await _db.runTransaction(async tx => {
    const snap = await tx.get(regaloRef);
    if (!snap.exists) {
      throw new functions.https.HttpsError('not-found', 'Ese código no existe.');
    }
    const r = snap.data();
    if (r.usado) {
      throw new functions.https.HttpsError('already-exists', 'Ese código ya fue canjeado.');
    }
    tx.update(regaloRef, {
      usado: true,
      usadoPor: userEmail,
      usadoEn: admin.firestore.FieldValue.serverTimestamp(),
    });
    return r.cursoId;
  });

  const regaloData = (await regaloRef.get()).data();

  const userRef = _db.collection('usuarios').doc(userEmail);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    await userRef.set({
      cursos: [cursoId],
      cohorte: '2026',
      fechaRegistro: admin.firestore.FieldValue.serverTimestamp(),
    });
  } else {
    await userRef.update({ cursos: admin.firestore.FieldValue.arrayUnion(cursoId) });
  }

  functions.logger.info('Regalo canjeado', { userEmail, cursoId, codigo: huella(codigo) });
  return {
    cursoId,
    cursoNombre: regaloData.cursoNombre,
    cursoUrl: regaloData.cursoUrl || CURSO_URLS[cursoId] || '/escuela/abierta/',
  };
});

// -------------------------------------------------------
// reclamarPago: para compras hechas sin sesion (login diferido).
// El comprador paga como anonimo, recibe un codigo de acceso por mail y,
// si despues inicia sesion desde gracias.html, esto le habilita el curso
// directo sin tener que ir a /canjear a pegar el codigo a mano.
// -------------------------------------------------------
exports.reclamarPago = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }
  ensureInit();
  exigirMailVerificado(context);

  const callerEmail = (context.auth.token.email || '').toLowerCase().trim();
  if (!callerEmail) {
    throw new functions.https.HttpsError('failed-precondition', 'Tu cuenta no tiene un email asociado.');
  }

  const paymentId = String(data?.paymentId || '').trim();
  if (!paymentId) {
    throw new functions.https.HttpsError('invalid-argument', 'Falta el identificador de pago.');
  }

  const pagoSnap = await _db.collection('pagos_procesados').doc(paymentId).get();
  if (!pagoSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'No encontramos ese pago.');
  }
  const pago = pagoSnap.data();

  // Un regalo real (para otra persona) no se autoreclama: el codigo queda
  // para que el comprador lo comparta.
  if (pago.regalo) {
    return { granted: false, esRegalo: true };
  }
  if (!pago.codigoRegalo) {
    // Compra con sesion iniciada: el acceso ya se otorgo directo, nada que reclamar.
    return { granted: false, yaAsignado: true };
  }

  const regaloRef = _db.collection('regalos').doc(pago.codigoRegalo);
  const regaloSnap = await regaloRef.get();
  if (!regaloSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'Código no encontrado.');
  }
  const r = regaloSnap.data();

  if (r.usado) {
    if (r.usadoPor === callerEmail) {
      return { granted: true, cursoId: r.cursoId, cursoNombre: r.cursoNombre, cursoUrl: r.cursoUrl };
    }
    return { granted: false, yaCanjeado: true };
  }

  const compradorEmail = (r.compradoPor || '').toLowerCase().trim();
  if (compradorEmail && compradorEmail !== callerEmail) {
    return { granted: false, otroComprador: true };
  }

  try {
    await _db.runTransaction(async tx => {
      const s = await tx.get(regaloRef);
      if (s.data().usado) {
        throw new functions.https.HttpsError('already-exists', 'Ese código ya fue canjeado.');
      }
      tx.update(regaloRef, {
        usado: true,
        usadoPor: callerEmail,
        usadoEn: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
  } catch (e) {
    if (e instanceof functions.https.HttpsError && e.code === 'already-exists') {
      return { granted: false, yaCanjeado: true };
    }
    throw e;
  }

  const userRef = _db.collection('usuarios').doc(callerEmail);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    await userRef.set({
      cursos: [r.cursoId],
      cohorte: '2026',
      fechaRegistro: admin.firestore.FieldValue.serverTimestamp(),
    });
  } else {
    await userRef.update({ cursos: admin.firestore.FieldValue.arrayUnion(r.cursoId) });
  }

  functions.logger.info('Pago reclamado', { callerEmail, cursoId: r.cursoId, paymentId });
  return { granted: true, cursoId: r.cursoId, cursoNombre: r.cursoNombre, cursoUrl: r.cursoUrl };
});

// -------------------------------------------------------
// crearPago: MercadoPago
// -------------------------------------------------------
exports.crearPago = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: { status: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } });

  ensureInit();

  // Login opcional: si viene token valido lo usamos; si no, es una compra
  // anonima (la persona reclama el acceso despues, con un codigo). El precio
  // se valida siempre server-side, asi que no hay riesgo de manipulacion.
  let userEmail = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    try {
      const decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
      userEmail = decodedToken.email || null;
    } catch (e) { /* token invalido -> se trata como anonimo */ }
  }

  if (!(await checkRateLimit('crearPago', req, 15))) {
    return res.status(429).json({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Demasiados intentos. Probá de nuevo en unos minutos.' } });
  }

  const { cursoId, codigoDescuento } = req.body.data || {};
  // El nombre lo decide el servidor a partir del cursoId, igual que el
  // precio. Lo que manda el navegador queda solo como respaldo para un
  // curso que todavia no este en CURSO_NOMBRES (ver ahi arriba).
  const cursoNombre = nombreDeCurso(cursoId, sanitizeTexto(req.body.data?.cursoNombre, 200));
  const regalo = req.body.data?.regalo === true;
  const origen = sanitizeOrigen(req.body.data?.origen);

  const preciosBase = PRECIOS[cursoId];
  if (!cursoId || !cursoNombre || !preciosBase) {
    return res.status(400).json({ error: { status: 'INVALID_ARGUMENT', message: 'Faltan datos del curso.' } });
  }

  const codigoData = await validarCodigo(codigoDescuento, cursoId);
  const descuento = codigoData?.descuento || 0;
  const precio = Math.round(preciosBase.ars * (1 - descuento / 100));

  // Una consulta no vuelve a la pagina de gracias de la escuela.
  const vuelta = VUELTA_PAGO[cursoId];

  functions.logger.info('Iniciando crearPago', { cursoId, userEmail, precio, descuento });

  try {
    const preference = preferenciaMP();

    const result = await preference.create({
      body: {
        items: [{
          title: cursoNombre,
          quantity: 1,
          unit_price: precio,
          currency_id: 'ARS'
        }],
        ...(userEmail ? { payer: { email: userEmail } } : {}),
        back_urls: {
          success: `${process.env.SITE_URL}${vuelta ? vuelta.ok : '/escuela/abierta/gracias.html'}`,
          failure: `${process.env.SITE_URL}${vuelta ? vuelta.corte : '/escuela/abierta/'}`,
          pending: `${process.env.SITE_URL}${vuelta ? vuelta.corte : '/escuela/abierta/'}`
        },
        auto_approve: false,
        notification_url: 'https://us-central1-sebabru-e5563.cloudfunctions.net/mpWebhook',
        metadata: {
          curso_id: cursoId,
          curso_nombre: cursoNombre,
          user_email: userEmail || null,
          codigo_descuento: codigoData ? codigoDescuento.toUpperCase() : null,
          regalo: regalo ? 'true' : 'false',
          // Cuanto se esperaba cobrar, para que el webhook pueda comparar
          // (auditoria del 28/11/2026). Antes nadie comparaba el
          // transaction_amount con nada, asi que si el supuesto de que el
          // monto lo fija el servidor dejara de valer, no habria forma de
          // enterarse.
          precio_esperado: String(precio),
          ...origenAMetadata(origen),
        }
      }
    });

    functions.logger.info('Preferencia creada OK', { preferenceId: result.id });
    // El precio viaja de vuelta para que la pagina pueda medir la compra con
    // su monto real. Lo decide el servidor, igual que el nombre de lo que se
    // vende: es el unico que aplico el cupon. Antes el `value` del evento
    // `purchase` de GA4 salia de lo que la pagina hubiera guardado en
    // localStorage, y en los checkouts de cursos nadie lo guardaba, asi que
    // el informe de ingresos marcaba $0. No expone nada: es el importe que la
    // persona esta viendo en pantalla.
    return res.status(200).json({ result: { init_point: result.init_point, precio, moneda: 'ARS' } });

  } catch (error) {
    functions.logger.error('Error en crearPago:', { message: error.message, stack: error.stack });
    // Mensaje generico: el detalle va al log. Los mensajes internos nombran
    // variables de entorno, IDs de planilla y respuestas crudas del proveedor
    // de pago, que no tienen por que viajar al navegador.
    return res.status(500).json({ error: { status: 'INTERNAL', message: 'No se pudo generar el pago. Probá de nuevo en unos minutos.' } });
  }
});

// -------------------------------------------------------
// mpWebhook
// -------------------------------------------------------
exports.mpWebhook = functions.https.onRequest(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');

  ensureInit();

  if (!(await checkRateLimit('mpWebhook', req, 60))) {
    // Hasheada, igual que en el resto: el header crudo lo elige quien pega,
    // asi que ademas de ser un dato personal era texto ajeno en el log.
    functions.logger.warn('mpWebhook: rate limit alcanzado', { ip: ipHasheada(req) });
    return res.status(429).send('Too Many Requests');
  }

  const { type, data } = req.body;

  if (type !== 'payment' || !data?.id) return res.status(200).send('OK');

  // FALLA CERRADA desde la auditoria del 28/11/2026. Antes, sin el secreto
  // cargado, verificarFirmaMP devolvia true y el webhook aceptaba cualquier
  // pedido. El argumento era que rechazar todo dejaria sin acceso a quien
  // compra, y no se sostiene por dos razones: ese ya no es el unico camino
  // (quien vuelve al sitio activa por verificarPagoMP, y lo que no se active
  // queda custodiado y avisado por mail), y el aviso era un logger.error, que
  // en este proyecto no le avisa a nadie porque no hay ninguna alerta
  // configurada sobre los logs. O sea que el modo degradado podia durar meses
  // sin que nadie se enterara: fue exactamente lo que paso con el webhook
  // hasta el 13/11/2026.
  if (!process.env.MP_WEBHOOK_SECRET) {
    await custodiar({
      endpoint: 'mpWebhook',
      motivo: 'mp_webhook_sin_secreto',
      gravedad: 'grave',
      avisarSiempre: true,
      datos: { pagoId: String(data.id) },
      req,
    });
    // 503 y no 401: el pedido puede ser legitimo y el problema es nuestro.
    // Con un 5xx Mercado Pago reintenta, asi que el aviso no se pierde si el
    // secreto se carga en las proximas horas.
    return res.status(503).send('Webhook sin secreto de firma configurado');
  }

  if (!verificarFirmaMP(req, data.id)) {
    functions.logger.error('mpWebhook: firma invalida', { id: data.id });
    return res.status(401).send('Firma invalida');
  }

  // El body se loguea DESPUES de validar la firma. Antes era la primera
  // linea del endpoint, asi que cualquiera podia escribir lo que quisiera en
  // Cloud Logging con un POST sin firmar.
  functions.logger.info('Webhook recibido', { type, data });

  try {
    const paymentClient = pagoMP();

    const payment = await paymentClient.get({ id: data.id });

    if (payment.status !== 'approved') {
      functions.logger.info('Pago no aprobado', { id: data.id, status: payment.status });
      return res.status(200).send('OK');
    }

    const { curso_id, curso_nombre, user_email, codigo_descuento, regalo, precio_esperado } = payment.metadata || {};
    const esRegalo = regalo === 'true';

    // Reconciliar el importe. Se avisa y se sigue: el acceso se entrega
    // igual, porque cortarlo seria dejar sin curso a alguien que pago.
    // Las preferencias creadas antes del 28/11/2026 no traen
    // precio_esperado, asi que esas no se comparan.
    if (precio_esperado && payment.transaction_amount != null
        && Math.abs(Number(payment.transaction_amount) - Number(precio_esperado)) > 1) {
      await custodiar({
        endpoint: 'mpWebhook',
        motivo: 'importe_distinto_al_esperado',
        gravedad: 'grave',
        avisarSiempre: true,
        datos: {
          pagoId: String(data.id),
          cursoId: curso_id || null,
          esperado: String(precio_esperado),
          cobrado: `${payment.transaction_amount} ${payment.currency_id || 'ARS'}`,
        },
        req,
      });
    }
    const payerEmail = payment.payer?.email || null;
    // Compra anonima: no hay cuenta atada al pago -> se entrega por codigo.
    const esAnonima = !user_email;
    const porCodigo = esRegalo || esAnonima;

    if (!curso_id) {
      functions.logger.error('Metadata incompleta en pago', { id: data.id });
      return res.status(200).send('OK');
    }

    // Antes del chequeo de "ya procesado": verificarPagoMP puede haber
    // llegado primero. registrarCompra no duplica.
    await registrarCompra(`mp_${data.id}`, datosCompraMP(payment));

    // create() falla atomicamente si el doc ya existe (a diferencia de
    // get()+set(), que deja una ventana entre ambos pasos donde dos
    // notificaciones casi simultaneas del webhook pueden pasar las dos el
    // chequeo de "no existe todavia" antes de que la primera lo cree).
    const pagoRef = _db.collection('pagos_procesados').doc(String(data.id));
    try {
      await pagoRef.create({ procesadoEn: admin.firestore.FieldValue.serverTimestamp(), regalo: esRegalo, anonima: esAnonima });
    } catch (e) {
      if (e.code === 6 /* ALREADY_EXISTS */) {
        functions.logger.info('Pago ya procesado', { id: data.id });
        return res.status(200).send('OK');
      }
      throw e;
    }

    await contarUsoDescuento(pagoRef, codigo_descuento);

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
    });

    // El nombre del servidor gana. La metadata de una preferencia creada
    // antes del 28/11/2026 todavia trae el nombre que mando el navegador.
    const nombreCurso = nombreDeCurso(curso_id, curso_nombre || curso_id);

    if (PRODUCTOS_SIN_ACCESO.has(curso_id)) {
      await avisarPagoSinAcceso(transporter, {
        nombreProducto: nombreCurso,
        email: user_email || payerEmail,
        monto: payment.transaction_amount ?? null,
        moneda: payment.currency_id || 'ARS',
        metodo: 'Mercado Pago',
      });
      functions.logger.info('Pago sin acceso avisado', { id: data.id, curso_id });
      return res.status(200).send('OK');
    }

    if (porCodigo) {
      const codigo = await asegurarRegalo(pagoRef, {
        cursoId: curso_id, cursoNombre: nombreCurso, compradorEmail: user_email || payerEmail, origen: 'mp'
      });

      const destino = user_email || payerEmail;
      if (destino) {
        await transporter.sendMail({
          from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
          to: destino,
          bcc: 'espaciointeriorastrologia@gmail.com',
          subject: esRegalo ? `Tu código de regalo — ${nombreCurso}` : `Tu código de acceso — ${nombreCurso}`,
          html: emailRegaloHtml(nombreCurso, codigo, esRegalo),
          text: emailRegaloTexto(nombreCurso, codigo, esRegalo)
        });
      } else {
        functions.logger.warn('Pago por codigo sin email de destino', { id: data.id, codigo });
        await avisarCodigoSinDestino(transporter, {
          nombreProducto: nombreCurso, codigo, pagoId: data.id, metodo: 'Mercado Pago',
        });
      }

      functions.logger.info('Compra por codigo', { destino, curso_id, codigo, esRegalo });
      return res.status(200).send('OK');
    }

    const userRef = _db.collection('usuarios').doc(user_email.toLowerCase().trim());
    await userRef.set({ cursos: admin.firestore.FieldValue.arrayUnion(curso_id) }, { merge: true });

    functions.logger.info('Acceso otorgado', { user_email, curso_id });

    const cursoUrl = `${process.env.SITE_URL}${CURSO_URLS[curso_id] || '/escuela/abierta/'}`;

    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: user_email,
      bcc: 'espaciointeriorastrologia@gmail.com',
      subject: `Tu acceso al curso — ${nombreCurso}`,
      html: emailAccesoHtml(nombreCurso, cursoUrl, user_email),
      text: emailAccesoTexto(nombreCurso, cursoUrl, user_email)
    });

    functions.logger.info('Email enviado', { user_email, curso_id });
    res.status(200).send('OK');

  } catch (error) {
    functions.logger.error('Error en mpWebhook:', error);

    // Mismo criterio que exitoPaypal, y por el mismo motivo. El candado de
    // `pagos_procesados` se toma ANTES de entregar el acceso, asi que si algo
    // falla de ahi en adelante el pago ya esta cobrado y el reintento de
    // Mercado Pago sale por la rama ALREADY_EXISTS con un "Pago ya procesado"
    // que es mentira: la persona pago y no tiene el curso.
    //
    // Soltar el candado es lo que deja que el reintento entregue de verdad.
    // Y la custodia va con avisarSiempre porque hay plata: dos pagos sin
    // entregar son dos problemas, no uno repetido. El logger.error de arriba
    // no le avisa a nadie (no hay alertas sobre los logs).
    //
    // Si el candado NO esta puesto, el error fue antes de cobrar: ahi no hay
    // nada que soltar ni plata de por medio.
    try {
      const candado = _db.collection('pagos_procesados').doc(String(data?.id));
      if (data?.id && (await candado.get()).exists) {
        await custodiar({
          endpoint: 'mpWebhook',
          motivo: 'pago_cobrado_sin_entregar',
          gravedad: 'grave',
          avisarSiempre: true,
          datos: { pagoId: String(data.id), error: error.message },
          contacto: {},
          req,
        });
        await candado.delete();
      }
    } catch (e) {
      functions.logger.error('No se pudo custodiar el fallo de mpWebhook', { error: e.message });
    }

    res.status(500).send('Error interno');
  }
});

// -------------------------------------------------------
// PayPal helpers
// -------------------------------------------------------
function paypalBase() {
  return process.env.PAYPAL_ENV === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
}

async function paypalToken() {
  const creds = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_SECRET}`).toString('base64');
  const r = await fetch(`${paypalBase()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Basic ${creds}` },
    body: 'grant_type=client_credentials'
  });
  const d = await r.json();
  return d.access_token;
}

function emailAccesoHtml(nombreCurso, cursoUrl, userEmail) {
  const fecha = new Date().toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  const nombreSeguro = escapeHtml(nombreCurso);
  const emailSeguro = escapeHtml(userEmail);
  return `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; color: #222;">
      <h2 style="color: #249b95;">¡Gracias por tu compra!</h2>
      <p>Tu pago fue acreditado. Ya tenés acceso a <strong>${nombreSeguro}</strong>.</p>
      <p style="text-align: center; margin: 30px 0;">
        <a href="${cursoUrl}"
           style="background:#249b95; color:white; padding:14px 28px; border-radius:6px;
                  text-decoration:none; font-weight:bold; font-size:1rem;">
          INGRESAR AL CURSO
        </a>
      </p>
      <p style="color:#888; font-size:0.85em;">
        Si el botón no funciona, copiá este link:<br>
        <a href="${cursoUrl}" style="color:#249b95;">${cursoUrl}</a>
      </p>
      <hr style="border:none; border-top:1px solid #eee; margin:30px 0;">
      <p style="color:#555; font-size:0.9em; line-height:1.7;">
        ¡Felicitaciones y espero que lo disfrutes!<br>
        Cualquier duda o pregunta, acá estoy: respondé este mismo mail.<br><br>
        Seba
      </p>
      <hr style="border:none; border-top:1px solid #eee; margin:24px 0;">
      <div style="font-family: 'Courier New', Courier, monospace; font-size:0.78em; color:#999; line-height:2;">
        COMPROBANTE DE ACCESO<br>
        ────────────────────────────<br>
        Curso &nbsp;&nbsp;: ${nombreSeguro}<br>
        Usuario : ${emailSeguro}<br>
        Fecha &nbsp;&nbsp;: ${fecha}<br>
        ────────────────────────────
      </div>
      ${pieDeMail()}
    </div>`;
}

// La version en texto plano del mail de acceso. No sale de textoDeParrafos:
// ese mail no son parrafos sino un boton y un comprobante.
function emailAccesoTexto(nombreCurso, cursoUrl, userEmail) {
  return textoDeParrafos([
    '¡Gracias por tu compra!',
    `Tu pago fue acreditado. Ya tenés acceso a ${nombreCurso}.`,
    `Entrá acá: ${cursoUrl}`,
    '¡Felicitaciones y espero que lo disfrutes! Cualquier duda o pregunta, acá estoy: respondé este mismo mail.',
    'Seba',
    `Comprobante de acceso — curso: ${nombreCurso} · usuario: ${userEmail}`,
    'Seba Bru Astrología · sebabru.com',
  ]);
}

function emailRegaloHtml(cursoNombre, codigo, esRegalo) {
  const nombreSeguro = escapeHtml(cursoNombre);
  const codigoSeguro = escapeHtml(codigo);
  const bajada = esRegalo
    ? `<p>Compartilo con quien quieras regalarle <strong>${nombreSeguro}</strong> — lo puede canjear cuando quiera en
         <a href="https://sebabru.com/canjear" style="color:#249b95;">sebabru.com/canjear</a>.</p>
       <p style="color:#888; font-size:0.85em;">Es un código de un solo uso: guardalo hasta que se lo pases a esa persona.</p>`
    : `<p>Con este código habilitás <strong>${nombreSeguro}</strong> en tu cuenta. Entrá a
         <a href="https://sebabru.com/canjear" style="color:#249b95;">sebabru.com/canjear</a>, iniciá sesión (o creá tu cuenta,
         es gratis) y pegá el código.</p>
       <p style="color:#888; font-size:0.85em;">Es un código de un solo uso. Guardá este mail.</p>`;
  return `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; color: #222;">
      <h2 style="color: #249b95;">¡Gracias por tu compra!</h2>
      <p>${esRegalo ? 'Acá va tu código de regalo para' : 'Tu pago fue acreditado. Tu código de acceso a'} <strong>${nombreSeguro}</strong>:</p>
      <p style="text-align: center; margin: 24px 0;">
        <span style="display:inline-block; background:#f5f5f5; border:1px dashed #249b95; border-radius:8px;
                     padding:14px 28px; font-family:'Courier New',monospace; font-size:1.3rem; letter-spacing:0.1em; color:#249b95;">
          ${codigoSeguro}
        </span>
      </p>
      ${bajada}
      <hr style="border:none; border-top:1px solid #eee; margin:30px 0;">
      <p style="color:#555; font-size:0.9em; line-height:1.7;">
        Cualquier duda, respondé este mismo mail.<br><br>
        Seba
      </p>
      ${pieDeMail()}
    </div>`;
}

// La version en texto plano del mail del codigo, por lo mismo que la del
// mail de acceso: el codigo va en un recuadro, no en un parrafo.
function emailRegaloTexto(cursoNombre, codigo, esRegalo) {
  return textoDeParrafos([
    '¡Gracias por tu compra!',
    esRegalo
      ? `Acá va tu código de regalo para ${cursoNombre}: ${codigo}`
      : `Tu pago fue acreditado. Tu código de acceso a ${cursoNombre} es: ${codigo}`,
    esRegalo
      ? 'Compartilo con quien quieras regalárselo: lo puede canjear cuando quiera en https://sebabru.com/canjear. Es un código de un solo uso, guardalo hasta que se lo pases a esa persona.'
      : 'Con este código habilitás el curso en tu cuenta. Entrá a https://sebabru.com/canjear, iniciá sesión (o creá tu cuenta, es gratis) y pegá el código. Es de un solo uso: guardá este mail.',
    'Cualquier duda, respondé este mismo mail.',
    'Seba',
    'Seba Bru Astrología · sebabru.com',
  ]);
}

// -------------------------------------------------------
// verificarPagoMP: verifica pago aprobado y activa acceso
// -------------------------------------------------------
exports.verificarPagoMP = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Debés iniciar sesión para verificar el pago.' });
  }

  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  const userEmail = decodedToken.email.toLowerCase().trim();
  const { paymentId } = req.body || {};

  if (!paymentId) {
    return res.status(400).json({ error: 'Falta el payment_id.' });
  }

  // Sin este limite se podian probar payment_id de a miles: los pagos sin
  // cuenta asociada entregan el codigo de regalo a quien llega primero, y el
  // payment_id viaja en la URL de vuelta de MP, asi que no hay que adivinarlo
  // de cero. Quien vuelve de pagar de verdad usa este endpoint una o dos veces.
  if (!(await checkRateLimit('verificarPagoMP', req, 10))) {
    return res.status(429).json({ error: 'Demasiados intentos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  try {
    const paymentClient = pagoMP();
    const payment = await paymentClient.get({ id: paymentId });

    if (payment.status !== 'approved') {
      return res.status(400).json({ error: 'El pago no está aprobado.', status: payment.status });
    }

    const metaEmail = (payment.metadata?.user_email || '').toLowerCase().trim();
    if (metaEmail && metaEmail !== userEmail) {
      return res.status(403).json({ error: 'El pago no corresponde a tu cuenta.' });
    }

    const curso_id = payment.metadata?.curso_id;
    if (!curso_id) {
      return res.status(400).json({ error: 'Metadata de curso incompleta.' });
    }

    await registrarCompra(`mp_${paymentId}`, datosCompraMP(payment));

    // Mismo candado que usa el webhook: el uso del cupon se cuenta una vez
    // por pago, sin importar cual de los dos caminos llego primero.
    const pagoRef = _db.collection('pagos_procesados').doc(String(paymentId));
    await contarUsoDescuento(pagoRef, payment.metadata?.codigo_descuento);

    const esRegalo = payment.metadata?.regalo === 'true';
    // Pago sin cuenta asociada (metaEmail vacío): no hay forma de confirmar
    // que quien llama a este endpoint con el payment_id (visible en la URL
    // de vuelta de MP) es realmente quien pagó. Lo tratamos igual que un
    // regalo: se genera/recupera un código de un solo uso en "regalos" (con
    // su propio chequeo de "ya usado") en vez de otorgar el curso directo a
    // cualquiera que llegue con el payment_id.
    const esAnonima = !metaEmail;

    if (esRegalo || esAnonima) {
      const cursoNombre = payment.metadata?.curso_nombre || curso_id;
      const codigo = await asegurarRegalo(pagoRef, {
        cursoId: curso_id, cursoNombre, compradorEmail: userEmail, origen: 'mp'
      });

      functions.logger.info('verificarPagoMP: regalo listo', { userEmail, curso_id, paymentId });
      return res.status(200).json({
        ok: true, regalo: true, codigoRegalo: codigo, cursoNombre,
        canjearUrl: `${process.env.SITE_URL}/canjear`
      });
    }

    const userRef = _db.collection('usuarios').doc(userEmail);
    await userRef.set({ cursos: admin.firestore.FieldValue.arrayUnion(curso_id) }, { merge: true });

    functions.logger.info('verificarPagoMP: acceso activado', { userEmail, curso_id, paymentId });

    const cursoUrl = CURSO_URLS[curso_id] || '/escuela/abierta/';
    return res.status(200).json({ ok: true, cursoId: curso_id, cursoUrl });

  } catch (error) {
    functions.logger.error('Error en verificarPagoMP:', error);
    return res.status(500).json({ error: 'Error al verificar el pago. Intentá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// crearPagoPaypal
// -------------------------------------------------------
exports.crearPagoPaypal = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: { status: 'METHOD_NOT_ALLOWED' } });

  ensureInit();

  // Login opcional: igual que crearPago, se puede pagar sin sesion y
  // reclamar el acceso despues con un codigo.
  let userEmail = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    try {
      const decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
      userEmail = decodedToken.email ? decodedToken.email.toLowerCase().trim() : null;
    } catch (e) { /* token invalido -> se trata como anonimo */ }
  }

  if (!(await checkRateLimit('crearPagoPaypal', req, 15))) {
    return res.status(429).json({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Demasiados intentos. Probá de nuevo en unos minutos.' } });
  }

  const { cursoId, codigoDescuento } = req.body.data || {};
  // El nombre lo decide el servidor a partir del cursoId, igual que el
  // precio. Lo que manda el navegador queda solo como respaldo para un
  // curso que todavia no este en CURSO_NOMBRES (ver ahi arriba).
  const cursoNombre = nombreDeCurso(cursoId, sanitizeTexto(req.body.data?.cursoNombre, 200));
  const regalo = req.body.data?.regalo === true;

  const preciosBase = PRECIOS[cursoId];
  if (!cursoId || !cursoNombre || !preciosBase) {
    return res.status(400).json({ error: { status: 'INVALID_ARGUMENT', message: 'Faltan datos del curso.' } });
  }

  const codigoData = await validarCodigo(codigoDescuento, cursoId);
  const descuento = codigoData?.descuento || 0;
  const precioUsd = (preciosBase.usd * (1 - descuento / 100)).toFixed(2);
  const origen = sanitizeOrigen(req.body.data?.origen);

  functions.logger.info('Iniciando crearPagoPaypal', { cursoId, userEmail, precioUsd, descuento });

  try {
    const token = await paypalToken();
    const orderRes = await fetch(`${paypalBase()}/v2/checkout/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          amount: { currency_code: 'USD', value: precioUsd },
          description: cursoNombre
        }],
        // landing_page GUEST_CHECKOUT hace que el checkout arranque en el
        // formulario de tarjeta en vez de la pantalla de login, para que se
        // pueda pagar sin cuenta de PayPal. Va en experience_context y no en
        // application_context: ese ultimo esta deprecado desde la v2.9 y sus
        // valores aceptados no incluyen GUEST_CHECKOUT. Es una preferencia,
        // no una garantia: PayPal puede ignorarla segun el pais del
        // comprador o si ya tiene sesion abierta.
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: 'Seba Bru Astrología',
              landing_page: 'GUEST_CHECKOUT',
              user_action: 'PAY_NOW',
              return_url: 'https://us-central1-sebabru-e5563.cloudfunctions.net/exitoPaypal',
              cancel_url: `${process.env.SITE_URL}${VUELTA_PAGO[cursoId] ? VUELTA_PAGO[cursoId].corte : '/escuela/abierta/'}`
            }
          }
        }
      })
    });
    const order = await orderRes.json();

    if (!order.id) throw new Error('PayPal no devolvió orden: ' + JSON.stringify(order));

    await _db.collection('ordenes_paypal').doc(order.id).set({
      cursoId,
      cursoNombre,
      userEmail,
      codigoDescuento: codigoData ? codigoDescuento.toUpperCase() : null,
      regalo,
      precioUsd,
      origen,
      status: 'pending',
      creadaEn: admin.firestore.FieldValue.serverTimestamp()
    });

    // Al mandar payment_source, PayPal devuelve el link como 'payer-action'
    // en vez de 'approve' (que es el de las ordenes sin payment_source). Se
    // aceptan los dos para no depender de ese detalle.
    const approveLink = order.links?.find(l => l.rel === 'payer-action' || l.rel === 'approve');
    if (!approveLink) throw new Error('PayPal no devolvio link de aprobacion: ' + JSON.stringify(order.links));
    functions.logger.info('Orden PayPal creada', { orderId: order.id });
    // Mismo motivo que en crearPago: el monto, para medir la compra. Va como
    // numero (precioUsd es el string de dos decimales que pide PayPal).
    return res.status(200).json({
      result: { approve_url: approveLink.href, precio: Number(precioUsd), moneda: 'USD' },
    });

  } catch (error) {
    functions.logger.error('Error en crearPagoPaypal:', { message: error.message });
    // Mensaje generico: el detalle va al log. Los mensajes internos nombran
    // variables de entorno, IDs de planilla y respuestas crudas del proveedor
    // de pago, que no tienen por que viajar al navegador.
    return res.status(500).json({ error: { status: 'INTERNAL', message: 'No se pudo generar el pago. Probá de nuevo en unos minutos.' } });
  }
});

// -------------------------------------------------------
// exitoPaypal
// -------------------------------------------------------
// -------------------------------------------------------
// crearPagoLibro: MercadoPago sin autenticación (libro)
// -------------------------------------------------------
exports.crearPagoLibro = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('crearPagoLibro', req, 10))) {
    return res.status(429).json({ error: 'Demasiados intentos. Probá de nuevo en unos minutos.' });
  }

  // El precio del libro por Mercado Pago, en un solo lugar: se cobra aca y se
  // devuelve abajo para que la pagina del pedido mida la compra con el monto
  // real. Estaba escrito 35000 en el checkout y otra vez, a mano, en el
  // `purchase` de /lilith/pedido/: dos numeros que podian separarse.
  const PRECIO_LIBRO_ARS = 35000;

  try {
    const preference = preferenciaMP();

    const result = await preference.create({
      body: {
        items: [{
          title: 'Luna Negra — Lilith en la Carta Natal',
          quantity: 1,
          unit_price: PRECIO_LIBRO_ARS,
          currency_id: 'ARS'
        }],
        back_urls: {
          success: `${process.env.SITE_URL}/lilith/pedido/?metodo=mp`,
          failure: `${process.env.SITE_URL}/lilith/`,
          pending: `${process.env.SITE_URL}/lilith/`
        },
        metadata: { producto: 'libro-lilith', ...origenAMetadata(sanitizeOrigen(req.body?.origen)) },
      }
    });

    functions.logger.info('Preferencia libro creada', { id: result.id });
    return res.status(200).json({
      init_point: result.init_point, precio: PRECIO_LIBRO_ARS, moneda: 'ARS',
    });

  } catch (error) {
    functions.logger.error('Error en crearPagoLibro:', error.message);
    return res.status(500).json({ error: 'No se pudo generar el pago. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// guardarPedido: Guarda datos de envío del libro
// -------------------------------------------------------
exports.guardarPedido = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('guardarPedido', req, 5))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const nombre = sanitizeTexto(req.body?.nombre, 200);
  const esquina = sanitizeTexto(req.body?.esquina, 300);
  const email = sanitizeTexto(req.body?.email, 200).toLowerCase();
  const metodo = sanitizeTexto(req.body?.metodo, 50) || 'desconocido';
  const pagoId = sanitizeTexto(req.body?.pagoId, 100) || null;
  const origen = sanitizeOrigen(req.body?.origen);

  if (!nombre || !esquina || !email) {
    return res.status(400).json({ error: 'Faltan campos obligatorios.' });
  }

  // A diferencia del resto del circuito de cobro, este endpoint recibia
  // "metodo"/"pagoId" del cliente y marcaba el pedido como "pagado" sin
  // confirmar nada contra Mercado Pago -> cualquiera podia mandar un pagoId
  // inventado. Ahora, si dice ser un pago con MP, se verifica de verdad.
  let estado = metodo === 'transferencia' ? 'transferencia a confirmar' : 'desconocido';
  let monto = metodo === 'transferencia' ? 30000 : null;

  if (metodo === 'mp') {
    if (!pagoId) {
      return res.status(400).json({ error: 'Falta el identificador del pago.' });
    }
    try {
      const paymentClient = pagoMP();
      const payment = await paymentClient.get({ id: pagoId });

      if (payment.status !== 'approved' || payment.metadata?.producto !== 'libro-lilith') {
        functions.logger.warn('guardarPedido: pago no valido para este pedido', { pagoId, status: payment.status, producto: payment.metadata?.producto });
        return res.status(400).json({ error: 'No pudimos verificar ese pago.' });
      }

      // Evita que el mismo pago real se reutilice para crear varios pedidos
      // (direcciones de envio distintas) con un solo pago de verdad.
      const yaUsado = await _db.collection('pedidos').where('pagoId', '==', pagoId).limit(1).get();
      if (!yaUsado.empty) {
        return res.status(409).json({ error: 'Este pago ya tiene un pedido registrado.' });
      }

      estado = 'pagado';
      monto = payment.transaction_amount ?? 35000;
    } catch (error) {
      // Ojo con lo que es esto: una excepcion de la API de Mercado Pago, o
      // sea un fallo transitorio NUESTRO, del lado de alguien que ya pago el
      // libro. Antes se contestaba "No pudimos verificar ese pago" y la
      // direccion de envio se perdia: la persona pagaba y el pedido no
      // existia en ningun lado.
      functions.logger.error('guardarPedido: error verificando pago MP', { pagoId, message: error.message });
      await custodiar({
        endpoint: 'guardarPedido',
        motivo: 'mp_no_responde_con_pago_hecho',
        gravedad: 'grave',
        avisarSiempre: true,
        datos: { nombre, esquina, email, metodo, pagoId, origen, error: error.message },
        contacto: { email, nombre },
        req,
      });
      // La respuesta deja de ser un error: el pedido quedo anotado y se
      // confirma a mano. Decirle "no pudimos verificar ese pago" a alguien que
      // acaba de pagar es alarmante, y ademas no es cierto.
      return res.status(200).json({
        ok: true,
        estado: 'pendiente',
        aviso: 'Tu pedido quedó anotado. Estamos confirmando el pago y te escribimos por mail.',
      });
    }
  }

  const pedidoId = uuidv4();

  try {
    await _db.collection('pedidos').doc(pedidoId).set({
      nombre,
      esquina,
      email,
      metodo,
      pagoId,
      origen,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    });

    await registrarCompra(`pedido_${pedidoId}`, {
      tipo: 'libro',
      producto: 'libro-lilith',
      nombre: 'Libro Luna Negra',
      metodo: metodo === 'mp' ? 'mercadopago' : metodo,
      monto,
      moneda: 'ARS',
      email,
      estado,
      pagoId,
      origen,
    });

    const filaOrigen = origen
      ? `<tr><td style="padding:10px;border-top:1px solid #eee;color:#888;">Origen</td><td style="padding:10px;border-top:1px solid #eee;">${escapeHtml([origen.source, origen.medium, origen.campaign].filter(Boolean).join(' / ') || (origen.gclid ? 'Google Ads (gclid)' : ''))}</td></tr>`
      : '';

    // A la cola, igual que el de las inscripciones: quien hace el pedido no
    // tiene que esperar el handshake con Gmail. Ver mails.js.
    await mails.encolarMail(_db, {
      para: 'sebruz@gmail.com',
      asunto: `📦 Nuevo pedido Luna Negra — ${nombre}`,
      motivo: 'pedido-libro',
      html: `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;">
          <h2 style="color:#249b95;">Nuevo pedido: Luna Negra</h2>
          <table style="width:100%;border-collapse:collapse;margin-top:16px;">
            <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;width:160px;">Nombre (DNI)</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(nombre)}</td></tr>
            <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Esquina de casa</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(esquina)}</td></tr>
            <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Email</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(email)}</td></tr>
            <tr><td style="padding:10px;color:#888;">Método de pago</td><td style="padding:10px;">${escapeHtml(metodo)}</td></tr>
            ${filaOrigen}
          </table>
          <p style="color:#aaa;font-size:0.82em;margin-top:20px;">ID: ${pedidoId}</p>
        </div>
      `,
    });

    functions.logger.info('Pedido guardado', { pedidoId, email, metodo });
    return res.status(200).json({ ok: true });

  } catch (error) {
    // Fallo la escritura del pedido o el mail. La direccion de envio no se
    // puede perder: a esta altura el pago ya salio.
    functions.logger.error('Error en guardarPedido:', error.message);
    await custodiar({
      endpoint: 'guardarPedido',
      motivo: 'no_se_pudo_guardar_el_pedido',
      gravedad: 'grave',
      avisarSiempre: true,
      datos: { pedidoId, nombre, esquina, email, metodo, pagoId, origen, estado, monto, error: error.message },
      contacto: { email, nombre },
      req,
    });
    return res.status(200).json({
      ok: true,
      estado: 'pendiente',
      aviso: 'Tu pedido quedó anotado. Te escribimos por mail para confirmarlo.',
    });
  }
});

// -------------------------------------------------------
// registrarTransferencia: la transferencia del curso se paga por fuera y
// el comprobante va por WhatsApp; esto deja anotado en "compras" que
// alguien aviso que transfirio (y de donde vino), para cruzarlo despues.
// -------------------------------------------------------
exports.registrarTransferencia = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  // Baja de 10 a 5 por la auditoria del 28/11/2026. Es escritura publica sin
  // captcha ni honeypot, y no se le pueden poner: no hay formulario, es un
  // boton que avisa "ya transferi". Lo que acota el dano es que la fila nace
  // con estado "transferencia avisada (a confirmar)" y que Finanzas cuenta lo
  // no confirmado aparte, asi que inflar esto no inventa un ingreso: ensucia
  // el panel. Cinco por conexion cada diez minutos es mas que suficiente para
  // alguien comprando, y con la clave de IP arreglada el tope ahora sirve.
  if (!(await checkRateLimit('registrarTransferencia', req, 5))) {
    return res.status(429).json({ error: 'Demasiados intentos.' });
  }

  // Un bot que completa todo manda el campo trampa. Una persona no lo ve.
  if (sanitizeTexto(req.body?.hp, 100)) {
    // Se contesta ok para no decirle que lo descubrimos, y no se custodia:
    // un bot no es un dato que alguien dejo.
    return res.status(200).json({ ok: true });
  }

  const cursoId = sanitizeTexto(req.body?.cursoId, 50);
  const preciosBase = PRECIOS[cursoId];
  if (!preciosBase) return res.status(400).json({ error: 'Curso inválido.' });

  const codigoData = await validarCodigo(sanitizeTexto(req.body?.codigoDescuento, 30), cursoId);
  const descuento = codigoData?.descuento || 0;
  // Mismo calculo que el checkout: transferencia = 10% + el descuento del
  // codigo. Si el producto tiene un precio propio de transferencia (las
  // consultas), ese reemplaza al 10% y el codigo se aplica sobre el.
  const monto = preciosBase.arsTransferencia
    ? Math.round(preciosBase.arsTransferencia * (1 - descuento / 100))
    : Math.round(preciosBase.ars * (1 - (10 + descuento) / 100));

  await registrarCompra(`transferencia_${uuidv4()}`, {
    tipo: 'curso',
    producto: cursoId,
    // El nombre lo decide el servidor: antes el panel de Finanzas mostraba
    // el texto que mandaba el navegador.
    nombre: nombreDeCurso(cursoId, sanitizeTexto(req.body?.cursoNombre, 200) || cursoId),
    metodo: 'transferencia',
    monto,
    moneda: 'ARS',
    email: null,
    regalo: req.body?.regalo === true,
    codigoDescuento: codigoData ? sanitizeTexto(req.body?.codigoDescuento, 30).toUpperCase() : null,
    estado: 'transferencia avisada (a confirmar)',
    origen: sanitizeOrigen(req.body?.origen),
  });
  return res.status(200).json({ ok: true });
});

// -------------------------------------------------------
// exitoPaypal
// -------------------------------------------------------
exports.exitoPaypal = functions.https.onRequest(async (req, res) => {
  ensureInit();

  if (!(await checkRateLimit('exitoPaypal', req, 20))) {
    return res.status(429).send('Demasiados intentos. Probá de nuevo en unos minutos.');
  }

  const orderId = req.query.token;
  if (!orderId) return res.redirect(`${process.env.SITE_URL}/escuela/abierta/`);

  try {
    const token = await paypalToken();
    const captureRes = await fetch(`${paypalBase()}/v2/checkout/orders/${orderId}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` }
    });
    const capture = await captureRes.json();

    if (capture.status !== 'COMPLETED') {
      functions.logger.error('Captura PayPal no completada', { orderId, status: capture.status });
      return res.redirect(`${process.env.SITE_URL}/escuela/abierta/`);
    }

    // Mismo fix de idempotencia atomica que en mpWebhook (ver comentario ahi).
    const pagoRef = _db.collection('pagos_procesados').doc(`paypal_${orderId}`);
    try {
      await pagoRef.create({ procesadoEn: admin.firestore.FieldValue.serverTimestamp() });
    } catch (e) {
      if (e.code === 6 /* ALREADY_EXISTS */) {
        return res.redirect(`${process.env.SITE_URL}/escuela/abierta/gracias.html`);
      }
      throw e;
    }

    const ordenSnap = await _db.collection('ordenes_paypal').doc(orderId).get();
    if (!ordenSnap.exists) {
      // El pago YA esta capturado y el candado YA esta puesto. Si saliamos por
      // aca sin mas, la persona veia "gracias", no recibia el acceso, y al
      // reintentar el candado la mandaba de nuevo a "gracias": un pago cobrado
      // y entregado a nadie, del que solo quedaba esta linea de log que no lee
      // ningun sistema.
      functions.logger.error('Orden PayPal no encontrada en Firestore', { orderId });
      await custodiar({
        endpoint: 'exitoPaypal',
        motivo: 'pago_cobrado_sin_orden',
        gravedad: 'grave',
        avisarSiempre: true,   // hay plata de por medio: nunca se agrupa
        datos: {
          orderId,
          capturaId: capture.purchase_units?.[0]?.payments?.captures?.[0]?.id || null,
          monto: capture.purchase_units?.[0]?.payments?.captures?.[0]?.amount || null,
        },
        contacto: { email: capture.payer?.email_address || '', nombre: [
          capture.payer?.name?.given_name, capture.payer?.name?.surname,
        ].filter(Boolean).join(' ') },
        req,
      });
      // Y se suelta el candado: sin esto el error es permanente y el reintento
      // de la persona se pierde en silencio. Soltarlo es seguro porque todavia
      // no se registro la compra ni se entrego nada.
      try {
        await pagoRef.delete();
      } catch (e) {
        functions.logger.error('No se pudo soltar el candado del pago PayPal', { orderId, error: e.message });
      }
      return res.redirect(`${process.env.SITE_URL}/escuela/abierta/gracias.html?pendiente=1`);
    }
    const { cursoId, cursoNombre, userEmail, codigoDescuento, regalo, origen: origenCompra } = ordenSnap.data();
    const payerEmail = capture.payer?.email_address || null;
    const esAnonima = !userEmail;
    const porCodigo = regalo || esAnonima;

    const cobrado = capture.purchase_units?.[0]?.payments?.captures?.[0]?.amount;

    // Reconciliar el importe, agregado el 28/11/2026. No es que haya un
    // camino conocido para pagar menos: el monto lo fija el servidor al crear
    // la orden y PayPal no deja cambiarlo. Pero nadie estaba comparando lo
    // cobrado con lo esperado, asi que si alguna vez ese supuesto deja de
    // valer -- un bug nuestro, un cambio en la API, una orden manipulada --
    // no habria forma de enterarse. El acceso se entrega igual: cortarlo
    // seria dejar sin curso a alguien que pago, y ante la duda el dato se
    // custodia y se avisa, que es el criterio del resto del sitio.
    const esperadoUsd = ordenSnap.data().precioUsd;
    if (cobrado && esperadoUsd && Math.abs(Number(cobrado.value) - Number(esperadoUsd)) > 0.01) {
      await custodiar({
        endpoint: 'exitoPaypal',
        motivo: 'importe_distinto_al_esperado',
        gravedad: 'grave',
        avisarSiempre: true,
        datos: {
          orderId,
          cursoId: cursoId || null,
          esperado: String(esperadoUsd),
          cobrado: `${cobrado.value} ${cobrado.currency_code || 'USD'}`,
        },
        req,
      });
    }

    await registrarCompra(`paypal_${orderId}`, {
      tipo: 'curso',
      producto: cursoId || null,
      nombre: cursoNombre || cursoId || null,
      metodo: 'paypal',
      monto: cobrado ? Number(cobrado.value) : null,
      moneda: cobrado?.currency_code || 'USD',
      email: (userEmail || payerEmail || '').toLowerCase() || null,
      regalo: !!regalo,
      codigoDescuento: codigoDescuento || null,
      estado: 'pagado',
      pagoId: `paypal_${orderId}`,
      origen: origenCompra || null,
    });

    if (codigoDescuento) {
      await _db.collection('codigos_descuento').doc(codigoDescuento).update({
        usos: admin.firestore.FieldValue.increment(1)
      });
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
    });

    if (PRODUCTOS_SIN_ACCESO.has(cursoId)) {
      await avisarPagoSinAcceso(transporter, {
        nombreProducto: cursoNombre || cursoId,
        email: userEmail || payerEmail,
        monto: cobrado ? cobrado.value : null,
        moneda: cobrado?.currency_code || 'USD',
        metodo: 'PayPal',
      });
      functions.logger.info('Pago sin acceso avisado', { orderId, cursoId });
      return res.redirect(`${process.env.SITE_URL}${VUELTA_PAGO[cursoId].ok}`);
    }

    if (porCodigo) {
      const destino = userEmail || payerEmail;
      const codigo = await asegurarRegalo(pagoRef, {
        cursoId, cursoNombre, compradorEmail: destino, origen: 'paypal'
      });

      if (destino) {
        await transporter.sendMail({
          from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
          to: destino,
          bcc: 'espaciointeriorastrologia@gmail.com',
          subject: regalo ? `Tu código de regalo — ${cursoNombre}` : `Tu código de acceso — ${cursoNombre}`,
          html: emailRegaloHtml(cursoNombre, codigo, regalo),
          text: emailRegaloTexto(cursoNombre, codigo, regalo)
        });
      } else {
        functions.logger.warn('Pago PayPal por codigo sin email de destino', { orderId, codigo });
        await avisarCodigoSinDestino(transporter, {
          nombreProducto: cursoNombre, codigo, pagoId: `paypal_${orderId}`, metodo: 'PayPal',
        });
      }

      functions.logger.info('Codigo PayPal generado', { destino, cursoId, codigo, regalo, esAnonima });
      const param = regalo ? 'regalo=1' : 'acceso=1';
      return res.redirect(`${process.env.SITE_URL}/escuela/abierta/gracias.html?metodo=paypal&${param}&codigo=${encodeURIComponent(codigo)}&paymentId=${encodeURIComponent('paypal_' + orderId)}`);
    }

    await _db.collection('usuarios').doc(userEmail).set({
      cursos: admin.firestore.FieldValue.arrayUnion(cursoId)
    }, { merge: true });

    functions.logger.info('Acceso PayPal otorgado', { userEmail, cursoId });

    const invToken = uuidv4();
    const inviteUrl = `${process.env.SITE_URL}/escuela/invitacion/?token=${invToken}`;

    await _db.collection('invitaciones').doc(invToken).set({
      token: invToken,
      cursoId,
      cursoUrl: CURSO_URLS[cursoId] || '/escuela/abierta/',
      emailDestino: userEmail,
      usada: false,
      creadaEn: admin.firestore.FieldValue.serverTimestamp(),
      paymentId: `paypal_${orderId}`,
      tipo: 'pago'
    });

    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: userEmail,
      bcc: 'espaciointeriorastrologia@gmail.com',
      subject: `Tu acceso al curso — ${cursoNombre}`,
      html: emailAccesoHtml(cursoNombre, inviteUrl, userEmail),
      text: emailAccesoTexto(cursoNombre, inviteUrl, userEmail)
    });

    functions.logger.info('Email PayPal enviado', { userEmail, cursoId, invToken: huella(invToken) });
    res.redirect(`${process.env.SITE_URL}/escuela/abierta/gracias.html`);

  } catch (error) {
    functions.logger.error('Error en exitoPaypal:', { message: error.message });

    // Si el candado esta puesto, la captura ya salio: el pago se cobro y lo
    // que fallo es algo de aca para adelante (registrar la compra, crear la
    // invitacion, mandar el mail). Eso no puede terminar en un redirect mudo.
    //
    // Si NO esta puesto, el error fue antes de cobrar y no hay plata de por
    // medio: ahi corresponde el redirect de siempre, porque mandarla a
    // "gracias" seria decirle que pago cuando no pago.
    let cobrado = false;
    try {
      const candado = _db.collection('pagos_procesados').doc(`paypal_${orderId}`);
      cobrado = (await candado.get()).exists;
      if (cobrado) {
        await custodiar({
          endpoint: 'exitoPaypal',
          motivo: 'pago_cobrado_sin_entregar',
          gravedad: 'grave',
          avisarSiempre: true,
          datos: { orderId, error: error.message },
          contacto: {},
          req,
        });
        // Mismo criterio que arriba: sin soltarlo, el reintento de la persona
        // sale por la rama ALREADY_EXISTS y se pierde en silencio.
        await candado.delete();
      }
    } catch (e) {
      functions.logger.error('No se pudo custodiar el fallo de exitoPaypal', { orderId, error: e.message });
    }

    res.redirect(cobrado
      ? `${process.env.SITE_URL}/escuela/abierta/gracias.html?pendiente=1`
      : `${process.env.SITE_URL}/escuela/abierta/`);
  }
});

// -------------------------------------------------------
// pendientes: lo que quedo sin procesar, para el panel.
//
// Va por callable con sesion de admin y no por lectura directa de Firestore:
// la coleccion esta cerrada en las reglas a proposito, porque adentro hay
// DNI, direcciones de envio y datos de nacimiento de gente que ni siquiera
// llego a completar su tramite.
// -------------------------------------------------------
const ADMINS_PANEL = ['sebruz@gmail.com', 'espaciointeriorastrologia@gmail.com', 'info@sebabru.com'];

// Se pide el mail verificado desde el 28/11/2026, igual que en
// firestore.rules. El motivo esta explicado ahi arriba y es el mismo: el
// sitio crea cuentas con contrasena y nunca mandaba verificacion, asi que un
// token podia traer una direccion que no es de quien la usa.
//
// Quien entra con Google no nota nada: Google siempre devuelve
// email_verified en true. A quien entre con mail y contrasena le va a decir
// que verifique, y el mensaje lo dice con esas palabras para que no sea un
// "acceso denegado" misterioso.
function mailVerificado(context) {
  return context.auth?.token?.email_verified === true;
}

function exigirAdmin(context) {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }
  const email = (context.auth.token.email || '').toLowerCase();
  if (!ADMINS_PANEL.includes(email)) {
    throw new functions.https.HttpsError('permission-denied', 'Solo admins.');
  }
  if (!mailVerificado(context)) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Entrá con Google, o verificá tu dirección de correo antes de abrir el panel.'
    );
  }
  return email;
}

exports.pendientes = functions.https.onCall(async (data, context) => {
  exigirAdmin(context);
  ensureInit();

  const accion = String(data?.accion || 'listar');

  if (accion === 'resolver') {
    const id = String(data?.id || '').trim();
    if (!id) throw new functions.https.HttpsError('invalid-argument', 'Falta el id.');
    await _db.collection('datos_sin_procesar').doc(id).set({
      estado: 'resuelto',
      resuelto: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return { ok: true };
  }

  const snap = await _db.collection('datos_sin_procesar')
    .where('estado', '==', 'pendiente')
    .limit(200)
    .get();

  // El orden se hace aca y no con orderBy para no pedir un indice compuesto.
  const filas = snap.docs.map(d => {
    const v = d.data();
    return {
      id: d.id,
      endpoint: v.endpoint || '',
      motivo: v.motivo || '',
      gravedad: v.gravedad || 'normal',
      contacto: v.contacto || {},
      datos: v.datos || null,
      creado: v.creado ? v.creado.toMillis() : 0,
    };
  }).sort((a, b) => b.creado - a.creado);

  return { ok: true, filas };
});

// -------------------------------------------------------
// Los pagos del padron.
//
// Un pago es un renglon, no un numero: monto, fecha, medio y a que cuota
// corresponde. El total pagado se calcula siempre a partir de esos
// renglones y nunca se tipea, porque un total escrito a mano es
// exactamente de donde salen las diferencias que no se pueden explicar
// (la planilla de 2026 tiene $255.000 asi en TERCER ANO).
//
// El plan dice cuanto hay que pagar y cuando. De ahi sale el unico estado
// que importa: al dia o atrasado. Lo calcula el servidor y no el navegador,
// para que la grilla de un curso y la vista general de deudores cuenten lo
// mismo.
// -------------------------------------------------------
const MEDIOS_PAGO = ['Transferencia', 'Mercado Pago', 'PayPal', 'Efectivo', 'Otro'];
const TIPOS_DE_PLAN = ['anual', 'semestral', 'mensual', 'beca', 'media'];

// Cuantas cuotas tiene cada tipo y cada cuantos meses vence una.
// Desde 2027 la cursada va de marzo a diciembre: diez cuotas seguidas, sin el
// salto de julio que tenia el esquema de ocho. Y el semestre son cinco meses,
// no seis, asi que la segunda cuota del plan semestral vence en agosto.
//
// `beca` no tiene cuotas: no es un plan de pago, es la ausencia de uno. No
// genera vencimientos y `deudaDeLaFila` la corta antes de calcular nada, asi
// que una beca no puede figurar atrasada ni sumar a "a cobrar".
// `media` (media beca) si paga, y paga igual que el mensual: lo que cambia es
// el total, que como todos los totales es personal y se carga a mano.
const FORMA_DEL_PLAN = {
  anual: { cuotas: 1, cada: 0 },
  semestral: { cuotas: 2, cada: 5 },
  mensual: { cuotas: 10, cada: 1 },
  beca: { cuotas: 0, cada: 0 },
  media: { cuotas: 10, cada: 1 },
};

// Lo que eligio en el formulario, traducido a un plan. Es solo el punto de
// partida: en el panel se puede cambiar persona por persona.
function planSegunLaFormaDePago(formaPago) {
  const f = String(formaPago || '');
  if (f.startsWith('En un solo pago')) return 'anual';
  if (f.startsWith('Por semestre')) return 'semestral';
  if (f.startsWith('En 10 cuotas')) return 'mensual';
  // El texto de 2026, que puede llegar de una pagina cacheada.
  if (f.startsWith('En 8 cuotas')) return 'mensual';
  return '';
}

// 'sv-SE' da la fecha en ISO (2027-03-14) sin armarla a mano, y con la zona
// de Argentina para que un pago cargado a las 22:00 no quede al dia
// siguiente.
function hoyEnArgentina() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Cordoba' });
}
function mesActualAR() { return hoyEnArgentina().slice(0, 7); }

function mesValido(mes) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(mes || '')); }

function mesSumado(mes, n) {
  const [anio, m] = String(mes).split('-').map(Number);
  const total = (m - 1) + n;
  const anioNuevo = anio + Math.floor(total / 12);
  const mesNuevo = ((total % 12) + 12) % 12 + 1;
  return `${anioNuevo}-${String(mesNuevo).padStart(2, '0')}`;
}

// El plan guardado, completado con lo que falte. Una fila sin plan no es un
// error: es alguien que todavia no arreglo como paga.
function planDeLaFila(v) {
  const guardado = v.plan && typeof v.plan === 'object' ? v.plan : null;
  const tipo = TIPOS_DE_PLAN.includes(guardado?.tipo)
    ? guardado.tipo
    : planSegunLaFormaDePago(v.campos?.formaPago);
  if (!tipo) return null;
  const forma = FORMA_DEL_PLAN[tipo];
  const cuotas = Number.isInteger(guardado?.cuotas) && guardado.cuotas > 0
    ? Math.min(guardado.cuotas, 24) : forma.cuotas;
  const total = Number.isFinite(guardado?.total) && guardado.total > 0 ? guardado.total : null;
  const desde = mesValido(guardado?.desde) ? guardado.desde : '';
  return { tipo, cuotas, total, desde };
}

// Los vencimientos que genera un plan. Sin mes de inicio no hay
// vencimientos: nada puede estar atrasado si no se sabe desde cuando.
function vencimientosDelPlan(plan) {
  if (!plan || !plan.desde) return [];
  const cada = FORMA_DEL_PLAN[plan.tipo].cada;
  const porCuota = plan.total ? Math.round(plan.total / plan.cuotas) : null;
  const salida = [];
  for (let i = 0; i < plan.cuotas; i++) {
    salida.push({ cuota: i + 1, mes: mesSumado(plan.desde, i * cada), monto: porCuota });
  }
  return salida;
}

// El estado de la plata de una fila. Devuelve siempre la misma forma, con
// plan o sin plan, para que el panel no tenga que preguntar.
function deudaDeLaFila(v) {
  const pagos = Array.isArray(v.pagos) ? v.pagos : [];
  const pagado = pagos.reduce((a, p) => a + (Number(p.monto) || 0), 0);
  const plan = planDeLaFila(v);
  const base = {
    tipo: plan?.tipo || '', cuotas: plan?.cuotas || 0, total: plan?.total ?? null,
    desde: plan?.desde || '', pagado, saldo: plan?.total ? plan.total - pagado : null,
    cuotasPagas: 0, cuotasPendientes: [], adeudaEsteMes: false,
    mesHoy: mesActualAR(), estado: plan ? 'sin_fecha' : 'sin_plan',
  };
  // Una beca no debe nada, nunca, y tampoco le falta el mes de inicio: no hay
  // cuotas que fechar. Sale con su propio estado para que la vista rapida la
  // cuente aparte en vez de mezclarla con quien esta al dia.
  if (plan && plan.tipo === 'beca') return { ...base, estado: 'beca', saldo: null, cuotas: 0 };
  if (!plan || !plan.desde) return base;

  const vencimientos = vencimientosDelPlan(plan);
  // Lo cobrado por cuota. Un pago con cuota en null es un pago suelto:
  // suma al total pero no cancela ninguna cuota, y se ve como tal.
  const porCuota = {};
  for (const p of pagos) {
    const c = Number(p.cuota);
    if (!Number.isInteger(c) || c < 1) continue;
    porCuota[c] = (porCuota[c] || 0) + (Number(p.monto) || 0);
  }

  const pendientes = [];
  let pagas = 0;
  for (const venc of vencimientos) {
    const cobrado = porCuota[venc.cuota] || 0;
    // Sin monto esperado alcanza con que haya un pago anotado: es el caso
    // de quien arreglo un precio que todavia no esta cargado.
    const saldada = venc.monto ? cobrado >= venc.monto : cobrado > 0;
    if (saldada) { pagas++; continue; }
    pendientes.push({
      cuota: venc.cuota, mes: venc.mes, monto: venc.monto,
      cobrado, vencida: venc.mes <= base.mesHoy,
    });
  }

  const vencidas = pendientes.filter(p => p.vencida);
  let estado;
  if (!pendientes.length) estado = 'pagado';
  else if (vencidas.length) estado = 'atrasado';
  else estado = 'al_dia';

  return {
    ...base, cuotasPagas: pagas, cuotasPendientes: pendientes, estado,
    // El mes corriente, que es la pregunta de la vista general.
    adeudaEsteMes: vencidas.length > 0,
  };
}

// -------------------------------------------------------
// adminPadron: el padron de estudiantes, para la pestana del panel.
//
// Va por callable y no por lectura directa de Firestore como el resto del
// panel de la escuela, y es a proposito: `padron` es la unica coleccion que
// junta mail, telefono, datos de nacimiento y (desde la etapa 2) la plata de
// todo el padron. Es el mismo criterio con el que ya estan cerradas
// agenda_pedidos ("abrirla al cliente seria publicar la lista de
// consultantes") y titulos ("tendria el padron de egresadxs con DNI
// incluido"). Abrirla ademas seria una copia mas de la lista de mails de
// admin en las reglas; aca hay una sola, server-side.
//
// Tres acciones escriben, y las tres dejan rastro en padron_movimientos:
// "quien puso esto en cero" tiene que tener respuesta.
// -------------------------------------------------------
async function anotarMovimientoDePadron(filaId, accion, antes, despues, quien) {
  try {
    await _db.collection('padron_movimientos').add({
      filaId, accion, antes: antes ?? null, despues: despues ?? null,
      quien, cuando: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (error) {
    // La auditoria no puede voltear la operacion que estaba auditando.
    functions.logger.error('No se pudo anotar el movimiento del padrón:', error.message);
  }
}

// Las doce columnas que no salen de un formulario: las arma el panel con un
// renderer propio (una fecha, un boton, una pastilla de estado) y por eso
// hasta el 25/11/2026 estaban escritas a mano en pintarPadron(), fuera de la
// lista de columnas. Eso las volvia las unicas que no se podian ni mover ni
// ocultar, y encajonaba a las columnas propias en el medio de la tabla.
//
// Ahora viajan al panel como pseudo-columnas con `fija: true`. Su orden y su
// `oculta` se guardan en `padron_columnas.estructura`, aparte de `columnas`,
// y es a proposito: `editarCampo` manda cualquier key que no conoce a
// `campos[key]` y `asegurarColumnasDePadron` agrega al final las del
// formulario que falten, asi que meterlas en el mismo arreglo crearia
// columnas fantasma con datos que nadie volveria a ver.
//
// `orden` aca es solo la semilla, y reproduce el orden que la tabla tenia en
// pantalla: las cuatro de identificacion primero (negativos), las del
// formulario en el medio (0..N, el que ya traen) y el resto al final (1000+).
// Cuando el panel guarda, todo se renumera con un contador unico.
// Plan, Pagado y Aula van pegadas al nombre (pedido de Seba, 25/11/2026): es
// lo que se mira al abrir la planilla, y al fondo de la tabla obligaba a
// cruzar el scroll horizontal para leerlas.
// `oculta: true` en la semilla: por omision se ven Nombre, Plan, Pagado y
// Aula, y nada mas (pedido de Seba, 26/11/2026). El resto esta ahi y vuelve
// desde el menu de la cabecera o desde el ojo del final de la tabla, porque
// ocultar no borra nada. Solo aplica a un curso que todavia no guardo su
// `estructura`: uno ya configurado desde el panel no se toca.
const COLUMNAS_FIJAS_PADRON = [
  { key: 'alta', label: 'Alta', orden: -1007, oculta: true },
  { key: 'nombre', label: 'Nombre', orden: -1006 },
  { key: 'plan', label: 'Plan', orden: -1005 },
  { key: 'pagado', label: 'Pagado', orden: -1004 },
  { key: 'aula', label: 'Aula', orden: -1003 },
  { key: 'email', label: 'Mail', orden: -1002, oculta: true },
  { key: 'telefono', label: 'Teléfono', orden: -1001, oculta: true },
  { key: 'nacimiento', label: 'Nacimiento', orden: 1001, oculta: true },
  { key: 'horaNacimiento', label: 'Hora', orden: 1002, oculta: true },
  { key: 'lugarNacimiento', label: 'Lugar', orden: 1003, oculta: true },
  { key: 'carta', label: 'Carta', orden: 1004, oculta: true },
  { key: 'baja', label: 'Baja', orden: 1005, oculta: true },
];
const KEYS_FIJAS_PADRON = new Set(COLUMNAS_FIJAS_PADRON.map((c) => c.key));

// Las columnas de un curso en el orden configurado, las del formulario y las
// fijas en una sola lista. El `orden` y el `oculta` existieron desde el primer
// dia en los documentos y nadie los miraba: hasta el 25/11/2026 la planilla
// pintaba las columnas en el orden en que las habia creado el formulario. El
// empate cae en el orden del arreglo, que es estable.
function columnasFusionadas(estructura, columnas) {
  const guardadas = (columnas || []).slice()
    .map((c, i) => ({
      ...c,
      fija: false,
      orden: Number.isFinite(c.orden) ? c.orden : i,
      oculta: Boolean(c.oculta),
    }));
  // Lo guardado de una fija gana sobre la semilla; una fija que todavia no
  // esta en `estructura` entra con su orden de origen y visible.
  const puesto = new Map(
    (estructura || [])
      .filter((c) => c && KEYS_FIJAS_PADRON.has(c.key))
      .map((c) => [c.key, c]),
  );
  const fijas = COLUMNAS_FIJAS_PADRON.map((base) => {
    const v = puesto.get(base.key) || {};
    return {
      key: base.key,
      label: v.label || base.label,
      tipo: 'fija',
      opciones: [],
      fija: true,
      orden: Number.isFinite(v.orden) ? v.orden : base.orden,
      // Sin nada guardado manda la semilla; con `estructura` guardada manda
      // lo que dejo el panel, tambien cuando dejo la columna a la vista.
      oculta: v.oculta === undefined ? Boolean(base.oculta) : Boolean(v.oculta),
    };
  });
  return fijas.concat(guardadas).sort((a, b) => a.orden - b.orden);
}

function columnasOrdenadas(docSnap) {
  const datos = docSnap && docSnap.exists ? docSnap.data() : {};
  return columnasFusionadas(datos.estructura, datos.columnas);
}

// La cursada y el arancel de un curso: lo guardado, completado con la semilla
// de FORMACIONES_ESCUELA. Lo cargado a mano gana.
function ajustesDelCurso(cursoId, docSnap) {
  const semilla = cursadaDeFormacion(cursoId);
  const v = docSnap && docSnap.exists ? docSnap.data() : {};
  // Un spread plano no sirve: los documentos creados antes de que existiera
  // la cursada traen `plan: { total: null, cuotas: null }`, y ese null taparia
  // las 10 cuotas de la semilla. Lo guardado gana solo si tiene valor.
  const conValor = (base, puesto) => {
    const salida = { ...base };
    for (const [k, val] of Object.entries(puesto || {})) {
      if (val !== null && val !== undefined && val !== '') salida[k] = val;
    }
    return salida;
  };
  return {
    cursada: conValor(semilla.cursada, v.cursada),
    plan: conValor(semilla.plan, v.plan),
    nombreCurso: v.nombreCurso || cursoId,
  };
}

// Lo que se manda al navegador. Los datos de nacimiento solo si se piden:
// la grilla por omision no los transporta, asi una pantalla compartida en
// clase no los muestra.
function filaDePadronParaElPanel(doc, conNacimiento) {
  const v = doc.data();
  return {
    id: doc.id,
    cursoId: v.cursoId || '',
    nombre: v.nombre || '',
    email: v.email || '',
    telefono: v.telefono || '',
    alta: v.alta || '',
    origen: v.origen || '',
    estado: v.estado || 'activo',
    campos: v.campos || {},
    pagado: v.pagado || 0,
    plan: v.plan ?? null,
    pagos: (Array.isArray(v.pagos) ? v.pagos : []).slice()
      .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))),
    // La cuenta la hace el servidor, no el navegador: asi la grilla de un
    // curso y la vista general de deudores dicen lo mismo.
    deuda: deudaDeLaFila(v),
    aulaDada: Boolean(v.aulaDada),
    tieneCarta: Boolean(v.nacimiento && v.nacimiento.fecha && v.nacimiento.hora),
    nacimiento: conNacimiento ? (v.nacimiento || null) : null,
  };
}

exports.adminPadron = functions.https.onCall(async (data, context) => {
  const quien = exigirAdmin(context);
  ensureInit();

  // El tope existe porque cada "listar" devuelve mails y telefonos de todo
  // un curso: una sesion robada no puede usarse de scraper.
  if (context.rawRequest) {
    const alcanza = await checkRateLimit('adminPadron', context.rawRequest, 300);
    if (!alcanza) throw new functions.https.HttpsError('resource-exhausted', 'Demasiados pedidos seguidos.');
  }

  const accion = String(data?.accion || 'listar');

  if (accion === 'cursos') {
    const snap = await _db.collection('padron_columnas').get();
    const cursos = snap.docs.map(d => ({
      cursoId: d.id,
      nombreCurso: d.data().nombreCurso || d.id,
      columnas: (d.data().columnas || []).filter(c => !c.oculta),
      archivo: CURSOS_ARCHIVO.has(d.id),
    }));
    // Los cursos configurados en el codigo que todavia no tienen a nadie
    // anotado: si no aparecieran, el panel se veria vacio el dia del
    // lanzamiento y no se sabria si es que no hay nadie o es que algo fallo.
    for (const f of FORMACIONES_ESCUELA) {
      if (cursos.some(c => c.cursoId === f.cursoId)) continue;
      cursos.push({ cursoId: f.cursoId, nombreCurso: f.nombre, columnas: [], archivo: false });
    }
    cursos.sort((a, b) => a.nombreCurso.localeCompare(b.nombreCurso, 'es'));
    // El panel los agrupa: los de archivo van a su propia subpestaña y no
    // entre los cuatro años en curso.
    const archivo = FORMACIONES_ARCHIVO
      .map(f => ({ ...(cursos.find(c => c.cursoId === f.cursoId) || { cursoId: f.cursoId, columnas: [] }), nombreCurso: f.nombre, archivo: true }));
    return { ok: true, cursos: cursos.filter(c => !c.archivo), archivo };
  }

  if (accion === 'listar') {
    const cursoId = String(data?.cursoId || '').trim();
    if (!cursoId) throw new functions.https.HttpsError('invalid-argument', 'Falta el curso.');
    const conNacimiento = data?.conNacimiento === true;

    const [filasSnap, colSnap] = await Promise.all([
      // Un solo where y el orden en memoria, igual que en pendientes: asi no
      // hace falta un indice compuesto, que es algo que falla en produccion.
      _db.collection('padron').where('cursoId', '==', cursoId).limit(500).get(),
      _db.collection('padron_columnas').doc(cursoId).get(),
    ]);
    const filas = filasSnap.docs
      .map(d => filaDePadronParaElPanel(d, conNacimiento))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    // Van TODAS las columnas, ordenadas, con su `oculta`: el panel tiene que
    // poder volver a mostrar una que se escondio, y para eso necesita saber
    // que existe.
    const columnas = columnasOrdenadas(colSnap);
    const ajustes = ajustesDelCurso(cursoId, colSnap);
    return { ok: true, columnas, filas, cursada: ajustes.cursada, plan: ajustes.plan };
  }

  if (accion === 'altaManual') {
    const cursoId = String(data?.cursoId || '').trim();
    const nombre = sanitizeTexto(data?.nombre, 200);
    if (!cursoId) throw new functions.https.HttpsError('invalid-argument', 'Falta el curso.');
    if (!nombre) throw new functions.https.HttpsError('invalid-argument', 'Falta el nombre.');

    const email = sanitizeTexto(data?.email, 200);
    const emailNorm = mailNormalizado(email);
    if (email && !EMAIL_VALIDO.test(emailNorm)) {
      throw new functions.https.HttpsError('invalid-argument', 'Ese mail no parece un mail.');
    }
    const clave = claveDePadron(cursoId, emailNorm, nombre);
    const filaRef = _db.collection('padron').doc(clave);
    if ((await filaRef.get()).exists) {
      throw new functions.https.HttpsError('already-exists', 'Esa persona ya está en este curso.');
    }

    // Si hay alguien con el mismo nombre escrito distinto, se avisa pero no
    // se bloquea: dos personas pueden llamarse igual.
    const nombreNorm = nombreNormalizado(nombre);
    const mismos = await _db.collection('padron')
      .where('cursoId', '==', cursoId).where('nombreNorm', '==', nombreNorm).limit(1).get();

    await filaRef.set({
      cursoId,
      email, emailNorm,
      nombre, nombreNorm,
      telefono: sanitizeTexto(data?.telefono, 50),
      nacimiento: {
        fecha: sanitizeTexto(data?.nacimiento?.fecha, 20),
        hora: sanitizeTexto(data?.nacimiento?.hora, 20),
        lugar: sanitizeTexto(data?.nacimiento?.lugar, 200),
      },
      origen: 'manual',
      formId: '', inscripcionId: '',
      alta: new Date().toISOString(),
      estado: 'activo',
      campos: {},
      // Con el plan del curso puesto, igual que una fila del formulario: un
      // alta a mano tambien tiene que figurar en los vencimientos.
      pagos: [], plan: await planInicialDePadron(cursoId, ''), pagado: 0,
      aulaDada: false,
      creado: admin.firestore.FieldValue.serverTimestamp(),
      actualizado: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoPor: quien,
    });
    await anotarMovimientoDePadron(clave, 'altaManual', null, { nombre, email }, quien);

    // La planilla sigue siendo el respaldo: el alta a mano tambien va. Reusa
    // la cola y el camino de siempre, con el cursoId como formId.
    await encolarFilaPlanilla({
      tipo: 'inscripcion', formId: cursoId,
      valores: {
        nombre, email, telefono: sanitizeTexto(data?.telefono, 50),
        fechaNacimiento: sanitizeTexto(data?.nacimiento?.fecha, 20),
        horaNacimiento: sanitizeTexto(data?.nacimiento?.hora, 20),
        lugarNacimiento: sanitizeTexto(data?.nacimiento?.lugar, 200),
      },
      estadoCarta: 'No: alta a mano',
      ahora: new Date().toISOString(),
    });

    const doc = await filaRef.get();
    return { ok: true, fila: filaDePadronParaElPanel(doc, true), avisoDuplicado: !mismos.empty };
  }

  if (accion === 'darAula') {
    const filaId = String(data?.filaId || '').trim();
    if (!filaId) throw new functions.https.HttpsError('invalid-argument', 'Falta la fila.');
    const filaRef = _db.collection('padron').doc(filaId);
    const fila = await filaRef.get();
    if (!fila.exists) throw new functions.https.HttpsError('not-found', 'Esa fila no existe.');
    const v = fila.data();
    if (!v.emailNorm) {
      throw new functions.https.HttpsError('failed-precondition', 'Sin dirección de mail no hay cuenta a la que darle el aula.');
    }

    // Las dos escrituras juntas o ninguna: si no, el panel diria que el
    // acceso esta dado y la persona no entraria (o al reves).
    const lote = _db.batch();
    lote.set(_db.collection('usuarios').doc(v.emailNorm), {
      cursos: admin.firestore.FieldValue.arrayUnion(v.cursoId),
      nombre: v.nombre || '',
      fechaRegistro: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    lote.set(filaRef, {
      aulaDada: true,
      aulaDadaEn: admin.firestore.FieldValue.serverTimestamp(),
      actualizado: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoPor: quien,
    }, { merge: true });
    await lote.commit();
    await anotarMovimientoDePadron(filaId, 'darAula', false, true, quien);
    return { ok: true };
  }

  if (accion === 'baja') {
    const filaId = String(data?.filaId || '').trim();
    if (!filaId) throw new functions.https.HttpsError('invalid-argument', 'Falta la fila.');
    const filaRef = _db.collection('padron').doc(filaId);
    const fila = await filaRef.get();
    if (!fila.exists) throw new functions.https.HttpsError('not-found', 'Esa fila no existe.');
    const antes = fila.data().estado || 'activo';
    const despues = antes === 'baja' ? 'activo' : 'baja';
    // Nunca un delete: una fila de menos es un dato que alguien dejo y que
    // ya no esta en ningun lado.
    await filaRef.set({
      estado: despues,
      actualizado: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoPor: quien,
    }, { merge: true });
    await anotarMovimientoDePadron(filaId, 'baja', antes, despues, quien);
    return { ok: true, estado: despues };
  }

  // Editar una celda. El mail no se puede cambiar y es a proposito: el id
  // del documento se deriva de el, asi que cambiarlo seria crear otra fila
  // y dejar la vieja dando vueltas. Para eso esta la baja y un alta nueva.
  if (accion === 'editarCampo') {
    const filaId = String(data?.filaId || '').trim();
    const key = String(data?.key || '').trim();
    if (!filaId || !key) throw new functions.https.HttpsError('invalid-argument', 'Falta la fila o el campo.');

    if (key === 'email' || key === 'emailNorm') {
      throw new functions.https.HttpsError('failed-precondition',
        'La dirección de mail no se edita: es la clave de la fila. Dale de baja y anotala de nuevo.');
    }

    const filaRef = _db.collection('padron').doc(filaId);
    const fila = await filaRef.get();
    if (!fila.exists) throw new functions.https.HttpsError('not-found', 'Esa fila no existe.');
    const v = fila.data();

    const PROPIOS = { nombre: 200, telefono: 50 };
    const parche = {
      actualizado: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoPor: quien,
    };
    const valor = sanitizeTexto(data?.valor, 2000);
    let antes;

    if (Object.prototype.hasOwnProperty.call(PROPIOS, key)) {
      antes = v[key] || '';
      parche[key] = sanitizeTexto(data?.valor, PROPIOS[key]);
      if (key === 'nombre') {
        if (!parche.nombre) throw new functions.https.HttpsError('invalid-argument', 'El nombre no puede quedar vacío.');
        parche.nombreNorm = nombreNormalizado(parche.nombre);
      }
    } else {
      // Cualquier otra cosa es una columna, y vive en campos[key]. Nunca
      // como campo de primer nivel: por eso agregar una columna no migra
      // ningun documento.
      antes = v.campos?.[key] ?? '';
      parche.campos = { [key]: valor };
    }

    await filaRef.set(parche, { merge: true });
    await anotarMovimientoDePadron(filaId, `editar:${key}`, antes, parche.campos ? valor : parche[key], quien);
    const doc = await filaRef.get();
    return { ok: true, fila: filaDePadronParaElPanel(doc, data?.conNacimiento === true) };
  }

  // El plan de pago de una persona: cuanto, en cuantas cuotas y desde que
  // mes. Sin mes de inicio nada puede estar atrasado, asi que el mes de
  // inicio es lo que enciende la cuenta de atrasos.
  if (accion === 'guardarPlan') {
    const filaId = String(data?.filaId || '').trim();
    if (!filaId) throw new functions.https.HttpsError('invalid-argument', 'Falta la fila.');
    const tipo = String(data?.tipo || '').trim();
    if (tipo && !TIPOS_DE_PLAN.includes(tipo)) {
      throw new functions.https.HttpsError('invalid-argument', 'Ese tipo de plan no existe.');
    }
    const desde = String(data?.desde || '').trim();
    if (desde && !mesValido(desde)) {
      throw new functions.https.HttpsError('invalid-argument', 'El mes de inicio va como 2027-03.');
    }
    const total = data?.total === null || data?.total === '' ? null : Number(data?.total);
    if (total !== null && (!Number.isFinite(total) || total < 0 || total > 1e12)) {
      throw new functions.https.HttpsError('invalid-argument', 'Ese total no es un número.');
    }
    const cuotasPedidas = data?.cuotas === null || data?.cuotas === '' ? null : Number(data?.cuotas);
    if (cuotasPedidas !== null && (!Number.isInteger(cuotasPedidas) || cuotasPedidas < 1 || cuotasPedidas > 24)) {
      throw new functions.https.HttpsError('invalid-argument', 'Las cuotas van de 1 a 24.');
    }

    const filaRef = _db.collection('padron').doc(filaId);
    const fila = await filaRef.get();
    if (!fila.exists) throw new functions.https.HttpsError('not-found', 'Esa fila no existe.');
    const antes = fila.data().plan ?? null;
    const plan = tipo
      ? { tipo, total, cuotas: cuotasPedidas || FORMA_DEL_PLAN[tipo].cuotas, desde }
      : null;

    await filaRef.set({
      plan,
      actualizado: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoPor: quien,
    }, { merge: true });
    await anotarMovimientoDePadron(filaId, 'guardarPlan', antes, plan, quien);
    const doc = await filaRef.get();
    return { ok: true, fila: filaDePadronParaElPanel(doc, data?.conNacimiento === true) };
  }

  // Anotar un pago. En transaccion porque `pagos` es un arreglo y dos
  // pestanas abiertas al mismo tiempo se pisarian: un pago perdido es
  // plata que la persona pago y que el panel dice que debe.
  if (accion === 'registrarPago') {
    const filaId = String(data?.filaId || '').trim();
    if (!filaId) throw new functions.https.HttpsError('invalid-argument', 'Falta la fila.');
    const monto = Number(data?.monto);
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1e12) {
      throw new functions.https.HttpsError('invalid-argument', 'El monto tiene que ser un número mayor que cero.');
    }
    const fecha = String(data?.fecha || '').trim() || hoyEnArgentina();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      throw new functions.https.HttpsError('invalid-argument', 'La fecha va como 2027-03-14.');
    }
    const medio = String(data?.medio || '').trim();
    if (medio && !MEDIOS_PAGO.includes(medio)) {
      throw new functions.https.HttpsError('invalid-argument', 'Ese medio de pago no está en la lista.');
    }
    const cuotaPedida = data?.cuota === null || data?.cuota === '' ? null : Number(data?.cuota);
    if (cuotaPedida !== null && (!Number.isInteger(cuotaPedida) || cuotaPedida < 1 || cuotaPedida > 24)) {
      throw new functions.https.HttpsError('invalid-argument', 'Esa cuota no existe.');
    }

    const pago = {
      id: crypto.randomBytes(8).toString('hex'),
      monto, fecha, medio: medio || 'Otro',
      cuota: cuotaPedida,
      nota: sanitizeTexto(data?.nota, 300),
      por: quien,
      creado: new Date().toISOString(),
    };

    const filaRef = _db.collection('padron').doc(filaId);
    await _db.runTransaction(async (tx) => {
      const fila = await tx.get(filaRef);
      if (!fila.exists) throw new functions.https.HttpsError('not-found', 'Esa fila no existe.');
      const pagos = Array.isArray(fila.data().pagos) ? fila.data().pagos.slice() : [];
      pagos.push(pago);
      // `pagado` es un derivado y se recalcula entero: nunca un += que
      // pueda quedar desfasado de los renglones que se ven.
      const pagado = pagos.reduce((a, p) => a + (Number(p.monto) || 0), 0);
      tx.set(filaRef, {
        pagos, pagado,
        actualizado: admin.firestore.FieldValue.serverTimestamp(),
        actualizadoPor: quien,
      }, { merge: true });
    });

    await anotarMovimientoDePadron(filaId, 'registrarPago', null, pago, quien);
    const doc = await filaRef.get();
    return { ok: true, fila: filaDePadronParaElPanel(doc, data?.conNacimiento === true) };
  }

  // Borrar un pago mal cargado. Queda en padron_movimientos con el renglon
  // completo: la plata que se saca de la cuenta tiene que poder rastrearse.
  if (accion === 'borrarPago') {
    const filaId = String(data?.filaId || '').trim();
    const pagoId = String(data?.pagoId || '').trim();
    if (!filaId || !pagoId) throw new functions.https.HttpsError('invalid-argument', 'Falta la fila o el pago.');

    const filaRef = _db.collection('padron').doc(filaId);
    const borrado = await _db.runTransaction(async (tx) => {
      const fila = await tx.get(filaRef);
      if (!fila.exists) throw new functions.https.HttpsError('not-found', 'Esa fila no existe.');
      const pagos = Array.isArray(fila.data().pagos) ? fila.data().pagos : [];
      // Un pago facturado no se borra. La factura existe en AFIP y no se
      // puede deshacer: lo que corresponde es una nota de crédito, y para eso
      // el renglón tiene que seguir estando.
      const facturado = pagos.find(p => p.id === pagoId && p.facturaId);
      if (facturado) {
        throw new functions.https.HttpsError('failed-precondition',
          `Ese pago está facturado (${facturado.facturaId}): hace falta una nota de crédito, no borrarlo.`);
      }
      const quedan = pagos.filter(p => p.id !== pagoId);
      if (quedan.length === pagos.length) {
        throw new functions.https.HttpsError('not-found', 'Ese pago ya no está.');
      }
      const pagado = quedan.reduce((a, p) => a + (Number(p.monto) || 0), 0);
      tx.set(filaRef, {
        pagos: quedan, pagado,
        actualizado: admin.firestore.FieldValue.serverTimestamp(),
        actualizadoPor: quien,
      }, { merge: true });
      return pagos.find(p => p.id === pagoId) || null;
    });

    await anotarMovimientoDePadron(filaId, 'borrarPago', borrado, null, quien);
    const doc = await filaRef.get();
    return { ok: true, fila: filaDePadronParaElPanel(doc, data?.conNacimiento === true) };
  }

  // Una columna nueva, sin deploy. La clave se deriva del titulo una sola
  // vez y despues no se vuelve a tocar: renombrar la columna no pierde los
  // datos que ya tiene cargados.
  if (accion === 'agregarColumna') {
    const cursoId = String(data?.cursoId || '').trim();
    const label = sanitizeTexto(data?.label, 80);
    if (!cursoId || !label) throw new functions.https.HttpsError('invalid-argument', 'Falta el curso o el título.');
    const tipo = ['texto', 'nota', 'numero'].includes(data?.tipo) ? data.tipo : 'texto';

    const key = nombreNormalizado(label).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    if (!key) throw new functions.https.HttpsError('invalid-argument', 'Ese título no sirve como columna.');
    // Una columna titulada "Plan" o "Alta" derivaria la key de una fija: dos
    // columnas con la misma key, y lo que se escribiera en campos[key] no se
    // veria nunca porque la fija pinta su propio renderer.
    if (KEYS_FIJAS_PADRON.has(key)) {
      throw new functions.https.HttpsError('already-exists', 'Ya hay una columna con ese título.');
    }

    const colRef = _db.collection('padron_columnas').doc(cursoId);
    await _db.runTransaction(async (tx) => {
      const doc = await tx.get(colRef);
      const columnas = doc.exists ? (doc.data().columnas || []) : [];
      if (columnas.some(c => c.key === key)) {
        throw new functions.https.HttpsError('already-exists', 'Ya hay una columna con ese título.');
      }
      // El maximo sale de las dos listas: desde que las fijas tambien se
      // ordenan, un orden sacado solo de `columnas` dejaria la columna nueva
      // en el medio de la tabla en vez de al final.
      const estructura = doc.exists ? (doc.data().estructura || []) : [];
      const orden = estructura.concat(columnas)
        .reduce((a, c) => Math.max(a, Number(c.orden) || 0), 0) + 1;
      columnas.push({ key, label, tipo, opciones: [], orden, oculta: false });
      tx.set(colRef, { cursoId, columnas }, { merge: true });
    });

    await anotarMovimientoDePadron(`columnas:${cursoId}`, 'agregarColumna', null, { key, label, tipo }, quien);
    return { ok: true, columnas: columnasOrdenadas(await colRef.get()) };
  }

  // Mover, renombrar y ocultar columnas. El orden de las columnas es
  // configuracion de la formacion y se guarda; el orden de las filas es una
  // vista y vive en la pantalla del panel.
  if (accion === 'guardarColumnas') {
    const cursoId = String(data?.cursoId || '').trim();
    if (!cursoId) throw new functions.https.HttpsError('invalid-argument', 'Falta el curso.');
    const pedidas = Array.isArray(data?.columnas) ? data.columnas : [];
    if (!pedidas.length) throw new functions.https.HttpsError('invalid-argument', 'No vino ninguna columna.');
    if (pedidas.length > 100) throw new functions.https.HttpsError('invalid-argument', 'Demasiadas columnas.');

    const colRef = _db.collection('padron_columnas').doc(cursoId);
    let despues = [];
    await _db.runTransaction(async (tx) => {
      const doc = await tx.get(colRef);
      // Antes esto cortaba con not-found. Desde que las columnas fijas
      // tambien se ordenan, un curso sin nadie anotado todavia no tiene
      // documento y igual tiene doce columnas que se pueden acomodar: cortar
      // seria no dejar preparar la planilla antes de la primera inscripcion.
      const actuales = doc.exists ? (doc.data().columnas || []) : [];
      const porKey = new Map(actuales.map(c => [c.key, c]));
      const fijasPuestas = new Map(
        ((doc.exists ? doc.data().estructura : null) || [])
          .filter(c => c && KEYS_FIJAS_PADRON.has(c.key))
          .map(c => [c.key, c]),
      );

      // `tipo` y `opciones` salen del documento: el navegador no los manda y
      // no tiene por que poder cambiarlos.
      //
      // El contador de orden es uno solo para las dos listas: es lo que
      // permite intercalar una columna propia entre dos fijas. Las fijas van
      // a `estructura` y las del formulario a `columnas`, y al leer se
      // fusionan por ese `orden` en columnasOrdenadas().
      const nuevas = [];
      const estructura = [];
      let orden = 0;
      for (const p of pedidas) {
        const key = String(p?.key || '');
        if (KEYS_FIJAS_PADRON.has(key)) {
          const base = COLUMNAS_FIJAS_PADRON.find(c => c.key === key);
          const vieja = fijasPuestas.get(key) || {};
          fijasPuestas.delete(key);
          estructura.push({
            key,
            label: sanitizeTexto(p?.label, 80) || vieja.label || base.label,
            oculta: p?.oculta === true,
            orden: orden++,
          });
          continue;
        }
        const vieja = porKey.get(key);
        // Una key que no existe se ignora, no se crea: las columnas se crean
        // por agregarColumna o por la config del formulario.
        if (!vieja) continue;
        porKey.delete(vieja.key);
        nuevas.push({
          ...vieja,
          label: sanitizeTexto(p?.label, 80) || vieja.label || vieja.key,
          oculta: p?.oculta === true,
          orden: orden++,
        });
      }
      // Lo que no vino queda al final y con su dato intacto: una columna que
      // se cae de la lista no puede llevarse los campos[key] de cada fila.
      for (const sobrante of porKey.values()) {
        nuevas.push({ ...sobrante, orden: orden++ });
      }
      // Una fija que no vino en la lista tampoco se pierde: vuelve al final
      // visible, porque una columna que no se puede recuperar desde el panel
      // seria un dato escondido para siempre.
      for (const base of COLUMNAS_FIJAS_PADRON) {
        if (estructura.some(c => c.key === base.key)) continue;
        const vieja = fijasPuestas.get(base.key) || {};
        estructura.push({
          key: base.key,
          label: vieja.label || base.label,
          oculta: vieja.oculta === undefined ? Boolean(base.oculta) : Boolean(vieja.oculta),
          orden: orden++,
        });
      }
      tx.set(colRef, { cursoId, columnas: nuevas, estructura }, { merge: true });
      despues = columnasFusionadas(estructura, nuevas);
    });

    await anotarMovimientoDePadron(`columnas:${cursoId}`, 'guardarColumnas', null,
      { orden: despues.map(c => c.key), ocultas: despues.filter(c => c.oculta).map(c => c.key) }, quien);
    return { ok: true, columnas: despues };
  }

  // El inicio de clases y el arancel de una formacion. Sin mes de inicio no
  // hay vencimientos, asi que este dato es el que hace que "atrasado"
  // signifique algo.
  if (accion === 'guardarAjustesCurso') {
    const cursoId = String(data?.cursoId || '').trim();
    if (!cursoId) throw new functions.https.HttpsError('invalid-argument', 'Falta el curso.');

    const inicio = String(data?.inicio || '').trim();
    if (inicio && !/^\d{4}-\d{2}-\d{2}$/.test(inicio)) {
      throw new functions.https.HttpsError('invalid-argument', 'La fecha de inicio va como 2027-03-19.');
    }
    const desde = String(data?.desde || '').trim();
    if (desde && !mesValido(desde)) {
      throw new functions.https.HttpsError('invalid-argument', 'El mes de la primera cuota va como 2027-03.');
    }
    const tipo = String(data?.tipo || '').trim();
    if (tipo && !TIPOS_DE_PLAN.includes(tipo)) {
      throw new functions.https.HttpsError('invalid-argument', 'Ese tipo de plan no existe.');
    }
    const total = data?.total === null || data?.total === '' || data?.total === undefined ? null : Number(data.total);
    if (total !== null && (!Number.isFinite(total) || total < 0 || total > 1e12)) {
      throw new functions.https.HttpsError('invalid-argument', 'Ese total no es un número.');
    }
    const cuotas = data?.cuotas === null || data?.cuotas === '' || data?.cuotas === undefined ? null : Number(data.cuotas);
    if (cuotas !== null && (!Number.isInteger(cuotas) || cuotas < 1 || cuotas > 24)) {
      throw new functions.https.HttpsError('invalid-argument', 'Las cuotas van de 1 a 24.');
    }

    const cursada = {
      dia: sanitizeTexto(data?.dia, 40),
      horario: sanitizeTexto(data?.horario, 40),
      inicio,
    };
    const plan = { tipo, cuotas, desde, total };

    const colRef = _db.collection('padron_columnas').doc(cursoId);
    const antes = await colRef.get();
    await colRef.set({
      cursoId,
      nombreCurso: (antes.exists ? antes.data().nombreCurso : '')
        || (FORMACIONES_ESCUELA.find(f => f.cursoId === cursoId)?.nombre) || cursoId,
      cursada, plan,
    }, { merge: true });
    await anotarMovimientoDePadron(`columnas:${cursoId}`, 'guardarAjustesCurso',
      antes.exists ? { cursada: antes.data().cursada ?? null, plan: antes.data().plan ?? null } : null,
      { cursada, plan }, quien);

    const ajustes = ajustesDelCurso(cursoId, await colRef.get());
    return { ok: true, cursada: ajustes.cursada, plan: ajustes.plan };
  }

  // Completar el plan de las filas que no lo tienen. Es lo que arregla de una
  // vez las inscripciones que entraron antes de que el curso tuviera cargado
  // su inicio de clases.
  //
  // Nunca toca `total` ni `pagos`: completa solo lo que falta. Un plan que ya
  // esta cargado es una decision de alguien y no se discute.
  if (accion === 'aplicarPlanCurso') {
    const cursoId = String(data?.cursoId || '').trim();
    if (!cursoId) throw new functions.https.HttpsError('invalid-argument', 'Falta el curso.');

    const colSnap = await _db.collection('padron_columnas').doc(cursoId).get();
    const base = ajustesDelCurso(cursoId, colSnap).plan;
    if (!mesValido(base.desde)) {
      throw new functions.https.HttpsError('failed-precondition',
        'Primero cargá el mes de la primera cuota de esta formación.');
    }

    // El mismo where y el mismo limit que listar: 500 es tambien el tope de
    // un batch de Firestore, asi que las dos cosas cierran.
    const snap = await _db.collection('padron').where('cursoId', '==', cursoId).limit(500).get();
    const lote = _db.batch();
    let tocadas = 0;
    for (const d of snap.docs) {
      const v = d.data();
      if ((v.estado || 'activo') === 'baja') continue;
      const guardado = v.plan && typeof v.plan === 'object' ? v.plan : {};
      const tipo = TIPOS_DE_PLAN.includes(guardado.tipo)
        ? guardado.tipo
        : (planSegunLaFormaDePago(v.campos?.formaPago)
          || (TIPOS_DE_PLAN.includes(base.tipo) ? base.tipo : ''));
      if (!tipo) continue;
      const cuotas = Number.isInteger(guardado.cuotas) && guardado.cuotas > 0
        ? Math.min(guardado.cuotas, 24)
        : ((tipo === base.tipo && Number.isInteger(base.cuotas) && base.cuotas > 0)
          ? Math.min(base.cuotas, 24) : FORMA_DEL_PLAN[tipo].cuotas);
      const desde = mesValido(guardado.desde) ? guardado.desde : base.desde;
      const total = Number.isFinite(guardado.total) && guardado.total > 0 ? guardado.total : null;

      // Si ya decia exactamente esto, no se escribe: una escritura de mas es
      // un `actualizado` movido sin motivo.
      if (guardado.tipo === tipo && guardado.cuotas === cuotas
        && (guardado.desde || '') === desde && (guardado.total ?? null) === total) continue;

      lote.set(d.ref, {
        plan: { tipo, cuotas, desde, total },
        actualizado: admin.firestore.FieldValue.serverTimestamp(),
        actualizadoPor: quien,
      }, { merge: true });
      tocadas++;
    }
    if (tocadas) await lote.commit();
    await anotarMovimientoDePadron(`columnas:${cursoId}`, 'aplicarPlanCurso', null,
      { tocadas, desde: base.desde }, quien);
    return { ok: true, tocadas };
  }

  // La vista rapida. Dos preguntas en una sola lectura: como viene cada
  // formacion, y quien de todas las formaciones adeuda el mes.
  if (accion === 'resumen') {
    const snap = await _db.collection('padron').limit(2000).get();
    const porCurso = {};
    const deudores = [];
    const nombres = Object.fromEntries(FORMACIONES_ESCUELA.map(f => [f.cursoId, f.nombre]));
    for (const f of FORMACIONES_ARCHIVO) nombres[f.cursoId] = f.nombre;

    // El archivo de 2026, todos los cursos juntos. Va aparte de `cursos`
    // porque no comparte las cuentas: esas filas no tienen plan, asi que no
    // hay "atrasado" ni saldo que calcular.
    //
    // La deuda de 2026 en pesos NO existe en ninguna parte: la planilla
    // llevaba dos columnas, `resta` en PRIMER AÑO y `faltan` en SEGUNDO, y lo
    // que tienen son CUOTAS que faltaban (valores de 0 a 10), no importes. El
    // BALANCE 2026 declara TOTAL DEBEN $0. Asi que se devuelven las cuotas
    // como cuotas y la pantalla lo aclara: inventar un monto multiplicandolas
    // por un arancel seria fabricar una deuda que nadie registro.
    const archivo = { cursos: {}, filas: 0, cobrado: 0, cuotas: 0, filasConCuotas: 0 };
    const cuotasQueFaltan = (v) => {
      for (const key of ['resta', 'faltan']) {
        const crudo = String((v.campos || {})[key] ?? '').replace(/[^\d]/g, '');
        if (crudo !== '') return Number(crudo);
      }
      return null;
    };

    for (const d of snap.docs) {
      const v = d.data();
      const cursoId = v.cursoId || 'sin_curso';
      // El archivo de 2026 no entra en la vista rapida: suma a Finanzas, pero
      // no tiene por que aparecer todos los dias entre quienes deben el mes.
      if (CURSOS_ARCHIVO.has(cursoId)) {
        const a = archivo.cursos[cursoId] || (archivo.cursos[cursoId] = {
          cursoId, nombreCurso: nombres[cursoId] || cursoId,
          filas: 0, cobrado: 0, cuotas: 0, filasConCuotas: 0,
        });
        const cuotas = cuotasQueFaltan(v);
        a.filas++;
        a.cobrado += Number(v.pagado) || 0;
        archivo.filas++;
        archivo.cobrado += Number(v.pagado) || 0;
        if (cuotas !== null) {
          a.cuotas += cuotas;
          a.filasConCuotas++;
          archivo.cuotas += cuotas;
          archivo.filasConCuotas++;
        }
        continue;
      }
      const c = porCurso[cursoId] || (porCurso[cursoId] = {
        cursoId, nombreCurso: nombres[cursoId] || cursoId,
        total: 0, activos: 0, bajas: 0, alDia: 0, atrasados: 0,
        anualPagado: 0, becas: 0, sinPlan: 0, sinFecha: 0, cobrado: 0, aCobrar: 0,
        falta: 0, sinTotal: 0,
      });
      c.total++;
      if ((v.estado || 'activo') === 'baja') { c.bajas++; continue; }
      c.activos++;

      const deuda = deudaDeLaFila(v);
      c.cobrado += deuda.pagado;
      // Lo que falta se suma fila por fila, y NUNCA como "acordado menos
      // cobrado": aCobrar junta solo a quienes tienen total cargado a mano y
      // cobrado junta los pagos de todos, asi que la resta entre los dos
      // agregados no es de la misma gente. Daba negativo y lo tapaba un
      // Math.max, o sea un "Falta $0" que en realidad decia que la cuenta no
      // cierra. Una fila sin monto acordado no aporta un peso inventado -- el
      // arancel de lista no sirve, los descuentos son personales -- y se
      // cuenta aparte para que no desaparezca de la pantalla.
      if (deuda.total) {
        c.aCobrar += deuda.total;
        c.falta += Math.max(0, deuda.saldo || 0);
      } else if (deuda.estado === 'al_dia' || deuda.estado === 'atrasado' || deuda.estado === 'pagado') {
        c.sinTotal++;
      }

      if (deuda.estado === 'beca') c.becas++;
      else if (deuda.estado === 'sin_plan') c.sinPlan++;
      else if (deuda.estado === 'sin_fecha') c.sinFecha++;
      else if (deuda.estado === 'pagado') {
        // "Anual pagado" es el que pediste ver aparte: pago todo de una.
        if (deuda.tipo === 'anual') c.anualPagado++; else c.alDia++;
      } else if (deuda.estado === 'al_dia') c.alDia++;
      else if (deuda.estado === 'atrasado') {
        c.atrasados++;
        const vencidas = deuda.cuotasPendientes.filter(p => p.vencida);
        deudores.push({
          id: d.id, cursoId, nombreCurso: c.nombreCurso,
          nombre: v.nombre || '', email: v.email || '', telefono: v.telefono || '',
          tipo: deuda.tipo, pagado: deuda.pagado, saldo: deuda.saldo,
          cuotasVencidas: vencidas.map(p => ({ cuota: p.cuota, mes: p.mes, monto: p.monto })),
          desdeMes: vencidas.length ? vencidas[0].mes : '',
        });
      }
    }

    const cursos = Object.values(porCurso).sort((a, b) => a.nombreCurso.localeCompare(b.nombreCurso, 'es'));
    // Primero el que debe desde mas atras: es el orden en que conviene
    // escribirles.
    deudores.sort((a, b) => (a.desdeMes || '9999').localeCompare(b.desdeMes || '9999')
      || a.nombre.localeCompare(b.nombre, 'es'));
    archivo.cursos = Object.values(archivo.cursos)
      .sort((a, b) => a.nombreCurso.localeCompare(b.nombreCurso, 'es'));
    return { ok: true, cursos, deudores, archivo, mes: mesActualAR() };
  }

  throw new functions.https.HttpsError('invalid-argument', `Acción desconocida: ${accion}`);
});

// -------------------------------------------------------
// adminFinanzas: lo que entra, y lo que le toca a Clari
// -------------------------------------------------------
//
// Va por callable y con las colecciones cerradas de los dos lados, por el
// mismo motivo que `padron`: aca esta junta toda la plata de la escuela, y
// una lectura directa desde el navegador seria una copia mas de la lista de
// admins en las reglas.
//
// Tres criterios que no son obvios y conviene no deshacer:
//
//  1. **ARS y USD nunca se suman.** PayPal cobra en dolares y Mercado Pago en
//     pesos; un total unico seria un numero que no existe. Cada agregado
//     lleva las dos monedas por separado.
//  2. **Lo no confirmado va aparte.** Una compra con estado "transferencia
//     avisada (a confirmar)" es alguien que dijo que pago, no plata que
//     entro. Suma en su propio renglon y no en el total.
//  3. **Un pago a Clari es un renglon, nunca un numero tipeado**, igual que
//     los pagos del padron: el saldo es derivado y se recalcula entero.
const MES_CERO_FINANZAS = '2020-01-01';

function mesDeFecha(valor) {
  const s = String(valor || '');
  return /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : '';
}

// Las fechas de `compras` son Timestamp de servidor; las de `pagos[]` y las de
// los ingresos a mano son 'YYYY-MM-DD'. Esto las deja todas en lo segundo.
function fechaDeTimestamp(ts) {
  try {
    const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
    if (!d) return '';
    return d.toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Cordoba' });
  } catch (error) {
    return '';
  }
}

// Recorre una coleccion en paginas de verdad. Los `limit` del resto del panel
// son topes duros: aca no sirven, porque un total silenciosamente incompleto
// es peor que un error.
async function barrerColeccion(query, porDoc, tam = 500) {
  let ultimo = null;
  for (let vuelta = 0; vuelta < 200; vuelta++) {
    let q = query.limit(tam);
    if (ultimo) q = q.startAfter(ultimo);
    const snap = await q.get();
    if (snap.empty) return;
    for (const d of snap.docs) porDoc(d);
    if (snap.size < tam) return;
    ultimo = snap.docs[snap.docs.length - 1];
  }
}

function sumarEn(destino, moneda, monto) {
  const m = moneda === 'USD' ? 'USD' : 'ARS';
  destino[m] = (destino[m] || 0) + monto;
}

exports.adminFinanzas = functions.https.onCall(async (data, context) => {
  const quien = exigirAdmin(context);
  ensureInit();

  if (context.rawRequest) {
    const alcanza = await checkRateLimit('adminFinanzas', context.rawRequest, 300);
    if (!alcanza) throw new functions.https.HttpsError('resource-exhausted', 'Demasiados pedidos seguidos.');
  }

  const accion = String(data?.accion || 'resumen');
  const unDia = (v, porOmision) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : porOmision);
  const desde = unDia(data?.desde, MES_CERO_FINANZAS);
  const hasta = unDia(data?.hasta, hoyEnArgentina());

  async function configDeClari() {
    const doc = await _db.collection('finanzas_config').doc('clari').get();
    const v = doc.exists ? doc.data() : {};
    const p = Number(v.porcentaje);
    return {
      porcentaje: Number.isFinite(p) && p >= 0 && p <= 100 ? p : 10,
      desdeMes: mesValido(v.desdeMes) ? v.desdeMes : '',
    };
  }

  // Un solo barrido del padron y uno de compras, y de ahi salen todas las
  // vistas: los ingresos por fuente, los de las formaciones curso por curso y
  // la base del porcentaje de Clari.
  async function juntarTodo() {
    const porMes = {};          // mes -> fuente -> { ARS, USD }
    const porFuente = {};       // fuente -> { ARS, USD }
    const porCurso = {};        // cursoId -> { nombreCurso, archivo, ARS }
    const aConfirmar = {};
    let baseFormaciones = 0;    // pesos de formaciones en curso (la base de Clari)

    const anotar = (mes, fuente, moneda, monto) => {
      if (!monto) return;
      const m = porMes[mes] || (porMes[mes] = {});
      sumarEn(m[fuente] || (m[fuente] = {}), moneda, monto);
      sumarEn(porFuente[fuente] || (porFuente[fuente] = {}), moneda, monto);
    };

    const nombres = Object.fromEntries(FORMACIONES_ESCUELA.map(f => [f.cursoId, f.nombre]));
    for (const f of FORMACIONES_ARCHIVO) nombres[f.cursoId] = f.nombre;

    await barrerColeccion(_db.collection('padron').orderBy('__name__'), (d) => {
      const v = d.data();
      const cursoId = v.cursoId || 'sin_curso';
      // 2026 no cruza a Finanzas (decision de Seba del 26/11/2026): el archivo
      // es un campo de prueba para ver como funciona el padron, no plata que
      // haya que sumar de nuevo ni base del porcentaje de Clari. Se mira en su
      // propia vista rapida y ahi termina.
      if (CURSOS_ARCHIVO.has(cursoId)) return;
      for (const p of (Array.isArray(v.pagos) ? v.pagos : [])) {
        const monto = Number(p?.monto) || 0;
        const fecha = String(p?.fecha || '');
        if (monto <= 0 || fecha < desde || fecha > hasta) continue;
        anotar(mesDeFecha(fecha), 'formaciones', 'ARS', monto);
        const c = porCurso[cursoId] || (porCurso[cursoId] = {
          cursoId, nombreCurso: nombres[cursoId] || cursoId, archivo: false, ARS: 0,
        });
        c.ARS += monto;
        baseFormaciones += monto;
      }
    });

    // `compras` guarda la fecha como Timestamp: el rango se filtra en memoria
    // para no necesitar un indice compuesto el dia que haya que cruzarlo con
    // el producto o el estado.
    await barrerColeccion(_db.collection('compras').orderBy('fecha', 'desc'), (d) => {
      const v = d.data();
      const fecha = fechaDeTimestamp(v.fecha);
      if (!fecha || fecha < desde || fecha > hasta) return;
      // Una compra de prueba no es un ingreso. Se marca con `prueba: true` en
      // vez de borrarla: el pago existio en Mercado Pago y borrar el registro
      // seria perder el unico rastro que tenemos de el.
      if (v.prueba === true) return;
      const monto = Number(v.monto) || 0;
      if (monto <= 0) return;
      const moneda = v.moneda === 'USD' ? 'USD' : 'ARS';
      const fuente = v.producto === 'consulta' ? 'consultas'
        : v.tipo === 'libro' ? 'libro' : 'cursos';
      if (String(v.estado || '').startsWith('transferencia avisada')) {
        sumarEn(aConfirmar, moneda, monto);
        return;
      }
      anotar(mesDeFecha(fecha), fuente, moneda, monto);
    });

    await barrerColeccion(_db.collection('finanzas_ingresos').orderBy('__name__'), (d) => {
      const v = d.data();
      const fecha = String(v.fecha || '');
      const monto = Number(v.monto) || 0;
      if (monto <= 0 || fecha < desde || fecha > hasta) return;
      anotar(mesDeFecha(fecha), v.fuente === 'consultas' ? 'consultas' : 'manual',
        v.moneda === 'USD' ? 'USD' : 'ARS', monto);
    });

    const general = {};
    for (const f of Object.values(porFuente)) {
      sumarEn(general, 'ARS', f.ARS || 0);
      sumarEn(general, 'USD', f.USD || 0);
    }
    return {
      meses: Object.keys(porMes).sort().map(mes => ({ mes, fuentes: porMes[mes] })),
      porFuente, general, aConfirmar,
      cursos: Object.values(porCurso).sort((a, b) => a.nombreCurso.localeCompare(b.nombreCurso, 'es')),
      baseFormaciones,
    };
  }

  if (accion === 'resumen') {
    const todo = await juntarTodo();
    return { ok: true, desde, hasta, ...todo };
  }

  // Lo que le corresponde a Clari y lo que ya se le pago. El porcentaje sale
  // de la configuracion y no del codigo: cambiarlo no puede pedir un deploy.
  if (accion === 'clari') {
    const [config, todo, pagosSnap] = await Promise.all([
      configDeClari(),
      juntarTodo(),
      _db.collection('finanzas_clari').orderBy('fecha', 'desc').limit(500).get(),
    ]);
    const base = todo.baseFormaciones;
    const pagos = pagosSnap.docs
      .map(d => ({ id: d.id, ...d.data(), creado: undefined }))
      .filter(p => !config.desdeMes || mesDeFecha(p.fecha) >= config.desdeMes);
    const pagado = pagos.reduce((a, p) => a + (Number(p.monto) || 0), 0);
    const corresponde = Math.round(base * config.porcentaje / 100);
    return {
      ok: true, desde, hasta, config,
      base, corresponde, pagado, saldo: corresponde - pagado,
      pagos, porCurso: todo.cursos,
    };
  }

  // Los ingresos cargados a mano, para poder revisarlos y borrar uno mal
  // tipeado. Van aparte del resumen porque ahi entran sumados.
  if (accion === 'ingresos') {
    const snap = await _db.collection('finanzas_ingresos').orderBy('fecha', 'desc').limit(300).get();
    return {
      ok: true,
      ingresos: snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(i => i.fecha >= desde && i.fecha <= hasta),
    };
  }

  if (accion === 'clariConfig') {
    const p = Number(data?.porcentaje);
    if (!Number.isFinite(p) || p < 0 || p > 100) {
      throw new functions.https.HttpsError('invalid-argument', 'El porcentaje tiene que estar entre 0 y 100.');
    }
    const desdeMes = mesValido(data?.desdeMes) ? String(data.desdeMes) : '';
    const config = { porcentaje: p, desdeMes };
    await _db.collection('finanzas_config').doc('clari').set(config, { merge: true });
    await anotarMovimientoDeFinanzas('clari:config', 'clariConfig', null, config, quien);
    return { ok: true, config };
  }

  if (accion === 'clariRegistrar' || accion === 'ingresoRegistrar') {
    const esClari = accion === 'clariRegistrar';
    const monto = Number(data?.monto);
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1e12) {
      throw new functions.https.HttpsError('invalid-argument', 'El monto no parece un monto.');
    }
    const fecha = unDia(data?.fecha, hoyEnArgentina());
    const medio = MEDIOS_PAGO.includes(data?.medio) ? data.medio : 'Otro';
    const nota = sanitizeTexto(data?.nota, 300);
    const renglon = {
      monto: Math.round(monto), fecha, medio, nota, por: quien,
      creado: new Date().toISOString(),
    };
    if (!esClari) {
      renglon.concepto = sanitizeTexto(data?.concepto, 200);
      if (!renglon.concepto) {
        throw new functions.https.HttpsError('invalid-argument', 'Falta el concepto del ingreso.');
      }
      renglon.fuente = ['consultas', 'formaciones', 'cursos', 'otro'].includes(data?.fuente)
        ? data.fuente : 'otro';
      renglon.moneda = data?.moneda === 'USD' ? 'USD' : 'ARS';
    }
    const ref = await _db.collection(esClari ? 'finanzas_clari' : 'finanzas_ingresos').add(renglon);
    await anotarMovimientoDeFinanzas(`${esClari ? 'clari' : 'ingreso'}:${ref.id}`,
      accion, null, renglon, quien);
    return { ok: true, id: ref.id };
  }

  if (accion === 'clariBorrar' || accion === 'ingresoBorrar') {
    const esClari = accion === 'clariBorrar';
    const id = String(data?.id || '').trim();
    if (!id) throw new functions.https.HttpsError('invalid-argument', 'Falta el renglón.');
    const ref = _db.collection(esClari ? 'finanzas_clari' : 'finanzas_ingresos').doc(id);
    const doc = await ref.get();
    if (!doc.exists) throw new functions.https.HttpsError('not-found', 'Ese renglón ya no está.');
    // Un ingreso facturado no se borra, por lo mismo que un pago del padrón:
    // la factura existe en AFIP y lo que corresponde es una nota de crédito.
    if (doc.data().facturaId) {
      throw new functions.https.HttpsError('failed-precondition',
        `Ese ingreso está facturado (${doc.data().facturaId}): hace falta una nota de crédito, no borrarlo.`);
    }
    await ref.delete();
    await anotarMovimientoDeFinanzas(`${esClari ? 'clari' : 'ingreso'}:${id}`,
      accion, doc.data(), null, quien);
    return { ok: true };
  }

  throw new functions.https.HttpsError('invalid-argument', `Acción desconocida: ${accion}`);
});

// Misma idea que anotarMovimientoDePadron, y el mismo criterio: la auditoria
// no puede voltear la operacion que estaba auditando.
async function anotarMovimientoDeFinanzas(ref, accion, antes, despues, quien) {
  try {
    await _db.collection('finanzas_movimientos').add({
      ref, accion, antes: antes ?? null, despues: despues ?? null,
      quien, cuando: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (error) {
    functions.logger.error('No se pudo anotar el movimiento de finanzas:', error.message);
  }
}

// -------------------------------------------------------
// crearEnlace: admin crea un enlace maestro multi-uso
// -------------------------------------------------------
exports.crearEnlace = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesion.');
  }
  // Una sola lista para todo el panel: tres copias eran tres lugares donde
  // olvidarse de sumar a alguien.
  const ADMINS = ADMINS_PANEL;
  const email = (context.auth.token.email || '').toLowerCase();
  if (!ADMINS.includes(email)) {
    throw new functions.https.HttpsError('permission-denied', 'Solo admins pueden crear enlaces.');
  }
  ensureInit();

  const cursoId     = String(data?.cursoId || '').trim();
  const cursoNombre = String(data?.cursoNombre || cursoId).trim();
  const maxUsos     = Math.min(Math.max(parseInt(data?.maxUsos) || 20, 1), 500);
  const dias        = Math.min(Math.max(parseInt(data?.dias) || 7, 1), 365);

  if (!cursoId) {
    throw new functions.https.HttpsError('invalid-argument', 'cursoId requerido.');
  }

  const { randomBytes } = require('crypto');
  const token = randomBytes(12).toString('hex');

  const expiraEn = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);

  await _db.collection('enlaces').doc(token).set({
    cursoId,
    cursoNombre,
    activo: true,
    maxUsos,
    usos: 0,
    expiraEn,
    creadoEn: admin.firestore.FieldValue.serverTimestamp(),
  });

  functions.logger.info('Enlace creado', { email, cursoId, token: huella(token), maxUsos, dias });
  return { token };
});

// -------------------------------------------------------
// activarEnlace: enlace maestro multi-uso para talleres
// Firestore: enlaces/{token} = { cursoId, cursoNombre, activo, expiraEn, maxUsos, usos }
// -------------------------------------------------------
exports.activarEnlace = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debés iniciar sesion.');
  }
  ensureInit();
  exigirMailVerificado(context);

  const userEmail = (context.auth.token.email || '').toLowerCase().trim();
  if (!userEmail) {
    throw new functions.https.HttpsError('failed-precondition', 'Tu cuenta no tiene un email asociado.');
  }

  const token = String(data?.token || '').trim();
  if (!token) {
    throw new functions.https.HttpsError('invalid-argument', 'Token requerido.');
  }

  const enlaceRef = _db.collection('enlaces').doc(token);

  const result = await _db.runTransaction(async tx => {
    const snap = await tx.get(enlaceRef);
    if (!snap.exists) {
      throw new functions.https.HttpsError('not-found', 'Enlace invalido.');
    }
    const e = snap.data();
    if (!e.activo) {
      throw new functions.https.HttpsError('permission-denied', 'Este enlace esta desactivado.');
    }
    if (e.expiraEn && e.expiraEn.toDate && e.expiraEn.toDate() < new Date()) {
      throw new functions.https.HttpsError('permission-denied', 'Este enlace ya expiro.');
    }
    if (e.maxUsos && (e.usos || 0) >= e.maxUsos) {
      throw new functions.https.HttpsError('resource-exhausted', 'Este enlace alcanzo su limite de usos.');
    }
    tx.update(enlaceRef, { usos: admin.firestore.FieldValue.increment(1) });
    return { cursoId: e.cursoId, cursoNombre: e.cursoNombre };
  });

  const { cursoId, cursoNombre } = result;
  const userRef = _db.collection('usuarios').doc(userEmail);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    await userRef.set({
      cursos: [cursoId],
      cohorte: '2026',
      fechaRegistro: admin.firestore.FieldValue.serverTimestamp(),
    });
  } else {
    await userRef.update({ cursos: admin.firestore.FieldValue.arrayUnion(cursoId) });
  }

  functions.logger.info('Enlace activado', { userEmail, cursoId, token });
  return {
    cursoId,
    cursoNombre: cursoNombre || cursoId,
    cursoUrl: CURSO_URLS[cursoId] || '/escuela/',
  };
});

// -------------------------------------------------------
// registrarInscripcion: motor generico para formularios de inscripcion a
// eventos puntuales (seminarios, cursos cortos). Cada instancia nueva es
// solo una entrada mas en FORMULARIOS_INSCRIPCION -- no requiere tocar el
// resto de esta funcion. Cada respuesta se agrega como fila a una pestaña
// propia dentro del Google Sheets de SHEETS_SPREADSHEET_ID (se crea sola si
// todavia no existe) y se avisa por mail, igual que guardarPedido.
// -------------------------------------------------------
// A donde llegan los avisos de cada inscripcion (pedido de Seba, 2026-11).
const AVISOS_INSCRIPCION = 'info@sebabru.com';

// El consentimiento para la newsletter, aparte de la inscripcion: quien
// pide una consulta entra en la lista de consultas igual (es comunicacion
// sobre algo que pidio), pero a la lista de lunaciones solo entra si marca
// el casillero, que en el formulario viene desmarcado. Va como "campo
// final" para que la columna caiga al final de la planilla, y asi queda
// escrito con fecha, que es el respaldo si alguien alguna vez pregunta de
// donde salio su direccion.
const CAMPO_NOVEDADES = { key: 'novedades', label: 'Quiere novedades', maxLen: 3, opciones: ['Sí', 'No'] };

// El asunto del aviso que le llega a Seba cuando alguien llena un
// formulario. Las consultas lo arman con la modalidad y el nombre, para
// distinguirlas en la bandeja sin abrirlas; los formularios de la escuela
// siguen con el asunto generico. Lo que falte se omite, para no dejar un
// guion suelto colgando.
function asuntoDeAviso(piezas) {
  return piezas.map(p => String(p || '').trim()).filter(Boolean).join(' - ');
}

// El mail que recibe quien pide una consulta, apenas manda el formulario.
// Presencial y online solo cambian en dos parrafos, asi que el cuerpo es
// uno. Ojo: aca NO va el enlace de acceso al encuentro (Zoom, Meet) --
// todavia no hay turno, y ese enlace aparece en el mail de la reserva, que
// es cuando sirve. Redaccion de Seba, en plural (pedido del 2026-11-15).
function parrafosDeConsulta(nombre, conCarta, modalidad, urlAgenda, segundoParrafo, urlCarta) {
  const presencial = modalidad === 'Presencial';
  return [
    nombre ? `Hola, ${nombre}:` : 'Hola:',
    segundoParrafo,
    conCarta
      ? 'Te enviamos adjunta tu carta natal, calculada con la información que nos pasaste (fecha, hora y lugar de nacimiento). Por favor, revisá que esté todo bien; si notás algún error, respondé este mail y lo corregimos.'
      : '',
    urlCarta
      ? `Podés verlo en mi calculadora de cartas online: <a href="${urlCarta}">sebabru.com/cartas</a>`
      : '',
    // Sin agenda (falta el secreto, fallo el alta del pedido) se vuelve a
    // decir lo de antes: nunca un enlace que no lleva a ningun lado.
    urlAgenda
      ? (presencial
        ? `Si todavía no pudiste elegir el turno para nuestro encuentro presencial en Villa de las Rosas, 👉 <a href="${urlAgenda}">elegí el día y la hora acá</a>.`
        : `Si todavía no pudiste agendar el turno para nuestro encuentro, 👉 <a href="${urlAgenda}">elegí el día y la hora acá</a> (los horarios se muestran automáticamente según tu zona horaria: revisá que esté bien asignada).`)
      : 'El tiempo de espera para una sesión es de entre una y dos semanas: te escribimos para coordinar el día y la hora.',
    'Algunos detalles importantes:',
    presencial
      ? '<strong>Confirmación y ubicación:</strong> una vez que reserves, te enviamos las indicaciones exactas de cómo llegar.'
      : '<strong>Confirmación y plataforma:</strong> una vez que reserves, avisanos por acá qué día elegiste y por qué medio preferís que nos conectemos (Zoom, Google Meet o videollamada de WhatsApp), así te pasamos las indicaciones.',
    '<strong>Disponibilidad:</strong> los espacios para sesiones son bastante acotados. Si no encontrás ningún horario que te quede cómodo, escribinos y buscamos otra alternativa.',
    '<strong>Cambios:</strong> si necesitás reprogramar o cancelar, podés hacerlo desde el mismo enlace de reserva, pero te pedimos que nos avises con tiempo.',
    `Cualquier inconveniente para agendarte, avisale a mi asistente Clari al ${AGENDA_WHATSAPP_CLARI} o respondé este mail.`,
    '¡Nos vemos pronto!<br>Seba',
  ].filter(Boolean);
}

// -------------------------------------------------------
// LAS CUATRO FORMACIONES DE LA ESCUELA (ciclo 2027)
//
// Los cuatro anos son el mismo formulario con otro nombre, asi que la
// config la arma un helper y sumar el ano que viene es una linea. Lo que
// cambia de uno a otro es poco:
//
//   cursoId -> el slug del aula virtual (intro27, lectura27, ...). Es
//              tambien el formId del formulario y la clave del padron.
//   nombre  -> como se llama la formacion en el mail y en el aviso
//   grupo   -> el grupo con el que se guardan las cartas en la calculadora
//   hoja    -> la pestana de la planilla FORMACIONES (se crea sola)
//
// Tres cosas que no son decorativas:
//
//  1. columnasPorEncabezado: true hace que asegurarHojaInscripcion NO pise
//     la fila 1 y solo agregue al final los titulos que falten, asi las
//     columnas que Seba agrega a mano (PAGO, NOTA, los meses) quedan
//     intactas. Es el mismo modo que usan las consultas.
//  2. Los datos de nacimiento NO son requeridos, igual que en el Google
//     Form que esto reemplaza ("solo si no tenemos tus datos"): si faltan,
//     cartaDeInscripcion devuelve null, la columna Carta lo dice y el mail
//     sale sin adjunto, pero la inscripcion entra igual.
//  3. El orden de los campos es el orden de las columnas de la planilla
//     (ver encabezadosDeFormulario): un campo nuevo va SIEMPRE al final,
//     porque correr una columna que ya tiene datos seria un desastre.
// -------------------------------------------------------
const MODALIDADES_FORMACION = [
  'Virtual por Zoom',
  'Presencial en Villa de las Rosas',
  'A mi ritmo',
];

const FORMAS_DE_PAGO_FORMACION = [
  'En un solo pago',
  'Por semestre, en dos cuotas',
  'En 10 cuotas mensuales',
];

// Textos que ya no se ofrecen pero siguen siendo validos: una pagina abierta
// antes del deploy todavia los manda, y el rechazo de un campo con opciones
// contesta 400 sin custodiar nada, asi que seria una inscripcion perdida. No
// van en `opciones` para que no aparezcan en el desplegable del panel. El de
// las ocho cuotas es el esquema de 2026 y se puede sacar en marzo de 2027.
const FORMAS_DE_PAGO_VIEJAS = [
  'En 8 cuotas mensuales',
];

// El cupon. `codigoDescuento` es lo que escribio la persona; `descuentoCodigo`
// lo llena el servidor (de ahi el `delServidor`, que hace que el bucle de
// validacion no lo lea del navegador) con lo que el codigo dice de verdad. Son
// dos campos y no uno porque la columna del padron tiene que poder leerse sin
// ir a buscar el codigo a otra coleccion, y porque el valor validado no puede
// venir del cliente.
//
// Van al final de `camposFinales`, despues de novedades: el orden de los
// campos es el orden de las columnas de la planilla y correr una columna que
// ya tiene datos seria un desastre.
const CAMPO_CODIGO_DESCUENTO = { key: 'codigoDescuento', label: 'Código de descuento', maxLen: 40 };
const CAMPO_DESCUENTO_APLICADO = { key: 'descuentoCodigo', label: 'Descuento del código', maxLen: 20, delServidor: true };

const CONOCIMIENTOS_FORMACION = [
  'Sí, estudié con ustedes',
  'Sí, estudié en otra escuela',
  'No tengo estudios formales pero sí tengo conocimientos',
  'No tengo conocimientos',
];

// DE DONDE SALIO CADA PERSONA
//
// Dos datos distintos y conviene no confundirlos: esto es lo que la persona
// DICE, y los tres campos utm de mas abajo son lo que MIDIO el sitio. No
// siempre coinciden, y cuando no coinciden el interesante es este: alguien
// que llega por un link del mailing pero que se decidio por una historia de
// Instagram trae utm de mail y contesta Instagram.
//
// NO es obligatorio, por dos razones que apuntan al mismo lado. La primera es
// que asi lo pidio Seba: una sola pregunta, y quien no quiera contestarla se
// inscribe igual. La segunda es que el bucle de validacion de
// registrarInscripcion contesta 400 SIN custodiar nada, asi que un campo
// obligatorio nuevo haria perder la inscripcion de quien tenga la pagina
// abierta desde antes del deploy -- el mismo problema que documenta
// `opcionesViejas`.
//
// OJO: estas diez opciones estan escritas DOS VECES, aca y en
// public/formaciones/formulario.js (OPCIONES_COMO_LLEGO). Son dos mundos
// distintos (servidor y navegador) y no hay forma de compartir la lista; un
// texto que no coincida al byte es un 400. Si se toca una, tocar la otra.
const COMO_LLEGO_OPCIONES = [
  'Instagram (publicación)',
  'Instagram (historia o mensaje)',
  'YouTube',
  'Podcast (Spotify u otra app)',
  'Google',
  'Recomendación de alguien',
  'Comunidad de WhatsApp',
  'Mail o newsletter',
  'Ya había hecho una consulta o curso',
  'Otro',
];
const CAMPO_COMO_LLEGO = {
  key: 'comoLlegaste', label: 'Cómo llegó', maxLen: 60,
  opciones: COMO_LLEGO_OPCIONES,
};

// LA UTM DE LA INSCRIPCION
//
// Lo que midio el sitio: los parametros con los que la persona aterrizo, que
// public/origen.js le guarda en el navegador por 30 dias (la PRIMERA, no la
// ultima). Hasta el 05/12/2026 esto solo se guardaba en las compras, asi que
// de una fila del padron no habia forma de saber si llego por Instagram o por
// el mailing.
//
// Son tres columnas y no un objeto anidado por una razon practica: asi la
// planilla y el panel del padron las muestran solas, sin una linea de
// plomeria nueva. Y van `delServidor` porque el valor lo pone el servidor a
// partir del `origen` del pedido: lo que el navegador mande para estas claves
// se ignora, igual que en `descuentoCodigo`.
const CAMPOS_UTM = [
  { key: 'utmSource', label: 'utm source', maxLen: 200, delServidor: true },
  { key: 'utmMedium', label: 'utm medium', maxLen: 200, delServidor: true },
  { key: 'utmCampaign', label: 'utm campaign', maxLen: 200, delServidor: true },
];

// El telefono de contacto de los mails de inscripcion (pagos y "como llegar
// al presencial") es el de Clari, y sale de AGENDA_WHATSAPP_CLARI, mas abajo.
// Hubo dos constantes aca y una guardaba el celular de Seba, asi que los
// mails decian "escribile a Clari" con el numero equivocado.

// `cursada` y `arancel` son la semilla de lo que el panel muestra y edita
// despues: los escribe asegurarColumnasDePadron en padron_columnas/{cursoId} y
// desde ahi una inscripcion nueva nace con el plan puesto. Sin el mes de
// inicio nada puede figurar atrasado, asi que este dato no es decorativo.
//
// Salen de las paginas de /formaciones/, que son la fuente. El `total` va en
// null a proposito: los $80.000 x 10 son el precio de lista y los descuentos
// son personales, asi que un total de lista puesto a todos pondria en falsa
// deuda a casi todo el padron.
const FORMACIONES_ESCUELA = [
  { cursoId: 'intro27', grupo: 'Primer año 2027', hoja: 'INTRO 27',
    nombre: 'Primer año: Introducción al lenguaje astrológico',
    cursada: { dia: 'viernes', horario: '18 a 20', inicio: '2027-03-19' },
    arancel: { tipo: 'mensual', cuotas: 10, desde: '2027-03', total: null } },
  { cursoId: 'lectura27', grupo: 'Segundo año 2027', hoja: 'LECTURA 27',
    nombre: 'Segundo año',
    cursada: { dia: 'miércoles', horario: '18 a 20', inicio: '2027-03-17' },
    arancel: { tipo: 'mensual', cuotas: 10, desde: '2027-03', total: null } },
  { cursoId: 'pluton27', grupo: 'Tercer año 2027', hoja: 'PLUTON 27',
    nombre: 'Tercer año',
    cursada: { dia: 'jueves', horario: '18 a 20', inicio: '2027-03-18' },
    arancel: { tipo: 'mensual', cuotas: 10, desde: '2027-03', total: null } },
  { cursoId: 'transitos27', grupo: 'Cuarto año 2027', hoja: 'TRANSITOS 27',
    nombre: 'Cuarto año',
    cursada: { dia: 'sábados', horario: '11 a 13', inicio: '2027-03-20' },
    arancel: { tipo: 'mensual', cuotas: 10, desde: '2027-03', total: null } },
];

// Los cursos de 2026, importados de la planilla FORMACIONES 2026 para que lo
// cobrado el año pasado deje de vivir solo en Google Sheets. Son archivo: se
// pueden mirar y suman a Finanzas, pero no entran en la vista rapida de
// deudores, porque el año esta cerrado y reclamar una cuota de marzo de 2026
// no es lo que el panel tiene que recordar todos los dias.
//
// El prefijo `a26_` no es decorativo: los slugs de las aulas ya usan nombres
// como `linaje26` y `pluton26`, y un cursoId repetido mezclaria dos padrones.
// `hoja` es el nombre exacto de la pestaña en la planilla, que es lo que lee
// el importador (padron-2026.js en C:\dev\herramientas-sebabru).
const FORMACIONES_ARCHIVO = [
  { cursoId: 'a26_primero', hoja: 'PRIMER AÑO', nombre: '2026 · Primer año' },
  { cursoId: 'a26_segundo', hoja: 'SEGUNDO AÑO', nombre: '2026 · Segundo año' },
  { cursoId: 'a26_tercero', hoja: 'TERCER AÑO', nombre: '2026 · Tercer año' },
  { cursoId: 'a26_cuarto', hoja: 'CUARTO AÑO', nombre: '2026 · Cuarto año' },
  { cursoId: 'a26_escucha', hoja: 'ESCUCHA', nombre: '2026 · Escucha' },
  { cursoId: 'a26_linaje', hoja: 'LINAJE', nombre: '2026 · Linaje' },
  { cursoId: 'a26_lunanegra', hoja: 'LUNA NEGRA', nombre: '2026 · Luna Negra' },
  { cursoId: 'a26_revosolar', hoja: 'REVOSOLAR', nombre: '2026 · Revolución solar' },
  { cursoId: 'a26_saturno', hoja: 'SATURNO', nombre: '2026 · Saturno' },
  { cursoId: 'a26_pluton', hoja: 'Pluton Seminario suelto', nombre: '2026 · Plutón, seminario suelto' },
  { cursoId: 'a26_neptunoquiron', hoja: 'NEPTUNO QUIRON', nombre: '2026 · Neptuno y Quirón' },
  { cursoId: 'a26_abierta', hoja: 'ESCUELA ABIERTA', nombre: '2026 · Escuela abierta' },
];
const CURSOS_ARCHIVO = new Set(FORMACIONES_ARCHIVO.map(f => f.cursoId));

// La cursada y el arancel de una formacion, por cursoId. Devuelve una forma
// completa siempre, para que quien la use no tenga que preguntar.
function cursadaDeFormacion(cursoId) {
  const f = FORMACIONES_ESCUELA.find(x => x.cursoId === cursoId);
  return {
    cursada: { dia: '', horario: '', inicio: '', ...(f?.cursada || {}) },
    plan: { tipo: '', cuotas: null, desde: '', total: null, ...(f?.arancel || {}) },
  };
}

// El plan con el que nace una fila del padron: lo que eligio en el formulario
// para el tipo, y el inicio de clases del curso para los vencimientos.
//
// Antes nacia en null y quedaba "sin plan" hasta que alguien la abriera una
// por una, con el efecto de que la columna "Atrasados" de la vista rapida era
// un cero estructural. Si el curso no tiene mes de inicio cargado, devuelve
// null como antes: un plan sin vencimientos no agrega nada.
async function planInicialDePadron(cursoId, formaPago) {
  try {
    const doc = await _db.collection('padron_columnas').doc(cursoId).get();
    const base = {
      tipo: '', cuotas: null, desde: '', total: null,
      ...(doc.exists ? (doc.data().plan || {}) : {}),
    };
    const tipo = planSegunLaFormaDePago(formaPago)
      || (TIPOS_DE_PLAN.includes(base.tipo) ? base.tipo : '');
    if (!tipo) return null;
    const desde = mesValido(base.desde) ? base.desde : '';
    if (!desde) return null;
    // Las cuotas del curso valen solo si el tipo es el mismo: quien paga el
    // año de una no tiene diez cuotas porque el curso las tenga.
    const cuotas = (tipo === base.tipo && Number.isInteger(base.cuotas) && base.cuotas > 0)
      ? Math.min(base.cuotas, 24)
      : FORMA_DEL_PLAN[tipo].cuotas;
    const total = Number.isFinite(base.total) && base.total > 0 ? base.total : null;
    return { tipo, cuotas, desde, total };
  } catch (error) {
    // Un plan que no se pudo armar no puede voltear una inscripcion.
    functions.logger.error('No se pudo armar el plan inicial del padrón:', error.message);
    return null;
  }
}

function formacionDeAnio({ cursoId, nombre, grupo, hoja }) {
  return {
    hoja,
    columnasPorEncabezado: true,
    columnaCarta: 'Carta',
    nombreEvento: nombre,
    // El orden es el orden de las columnas de la planilla: lo nuevo va
    // SIEMPRE al final, porque correr una columna que ya tiene datos seria un
    // desastre (ver encabezadosDeFormulario).
    camposFinales: [
      CAMPO_NOVEDADES, CAMPO_CODIGO_DESCUENTO, CAMPO_DESCUENTO_APLICADO,
      CAMPO_COMO_LLEGO, ...CAMPOS_UTM,
    ],
    brevoLista: 'alumnos',
    campos: [
      { key: 'nombre', label: 'Nombre y apellido', maxLen: 200, requerido: true },
      { key: 'telefono', label: 'Teléfono', maxLen: 50, requerido: true },
      { key: 'email', label: 'Email', maxLen: 200, requerido: true },
      { key: 'fechaNacimiento', label: 'Fecha de nacimiento', maxLen: 20 },
      { key: 'horaNacimiento', label: 'Hora de nacimiento', maxLen: 20 },
      { key: 'lugarNacimiento', label: 'Lugar de nacimiento', maxLen: 200 },
      { key: 'conocimientos', label: 'Conocimientos astrológicos', maxLen: 80, requerido: true, opciones: CONOCIMIENTOS_FORMACION },
      { key: 'modalidad', label: 'Modalidad', maxLen: 40, requerido: true, opciones: MODALIDADES_FORMACION },
      { key: 'formaPago', label: 'Forma de pago', maxLen: 40, requerido: true,
        opciones: FORMAS_DE_PAGO_FORMACION, opcionesViejas: FORMAS_DE_PAGO_VIEJAS },
    ],
    // La misma cuenta de la calculadora que ya usan los demas formularios:
    // se lee de ahi para no tener la direccion escrita dos veces.
    carta: { para: FORMULARIOS_INSCRIPCION['tu-identidad-en-el-cielo'].carta.para, grupo },
    asuntoAviso: v => asuntoDeAviso(['Nueva inscripción', grupo, v.nombre]),
    // Redaccion adaptada del mail de Tu identidad en el cielo, que es el
    // unico formulario de la escuela que ya manda confirmacion. REVISAR con
    // Seba antes de la primera inscripcion de verdad.
    confirmacion: {
      asunto: `Tu inscripción a ${grupo}`,
      parrafos: (primerNombre, conCarta, modalidad, urlAgenda, urlCarta) => [
        primerNombre ? `Hola, ${primerNombre}:` : 'Hola:',
        `¡Gracias por inscribirte a <em>${nombre}</em>! Ya tengo tus datos.`,
        conCarta
          ? 'Te mando adjunta tu carta natal, calculada con los datos que me pasaste (fecha, hora y lugar de nacimiento). Revisá que estén bien: si algo no coincide, respondé este mail y la corrijo.'
          : '',
        urlCarta
          ? `Podés verlo en mi calculadora de cartas online: <a href="${urlCarta}">sebabru.com/cartas</a>`
          : '',
        modalidad === 'Presencial en Villa de las Rosas'
          ? `Pedile la información sobre cómo llegar a Clari: ${AGENDA_WHATSAPP_CLARI}.`
          : 'Antes de empezar te escribo con los enlaces y todo lo que necesitás para cursar.',
        `Para datos del pago podés escribirle a Clari al ${AGENDA_WHATSAPP_CLARI}.`,
        '¡Nos vemos pronto!<br>Seba',
      ].filter(Boolean),
    },
    // Lo que hace que la inscripcion quede en el padron de Firestore y no
    // solo en la planilla: ver encolarPadron / escribirFilaPadron.
    padron: { cursoId },
  };
}

const FORMULARIOS_INSCRIPCION = {
  'tu-identidad-en-el-cielo': {
    hoja: 'Identidad astral',
    columnaCarta: 'Carta',
    nombreEvento: 'Tu identidad en el cielo',
    camposFinales: [CAMPO_NOVEDADES],
    brevoLista: 'alumnos',
    campos: [
      { key: 'nombre', label: 'Nombre', maxLen: 200, requerido: true },
      { key: 'telefono', label: 'Teléfono', maxLen: 50, requerido: true },
      { key: 'fechaNacimiento', label: 'Fecha de nacimiento', maxLen: 20, requerido: true },
      { key: 'horaNacimiento', label: 'Hora de nacimiento', maxLen: 20, requerido: true },
      { key: 'lugarNacimiento', label: 'Lugar de nacimiento', maxLen: 200, requerido: true },
      { key: 'email', label: 'Email', maxLen: 200, requerido: true },
      // Al final, para no correr las columnas que ya tenia la planilla.
      { key: 'modalidad', label: 'Modalidad', maxLen: 20, requerido: true, opciones: ['Presencial', 'Online'] },
    ],
    // La carta de cada inscripto se guarda en "Mis cartas" de la
    // calculadora de esta cuenta, con el nombre del curso como grupo.
    carta: { para: 'sebruz@gmail.com', grupo: 'Tu identidad en el cielo' },
    // Mail de confirmacion a quien se inscribe, con su carta en PDF
    // (lo manda enviarCartaInscripcion). A quien cursa online, con el Zoom.
    confirmacion: {
      asunto: 'Tu inscripción a Tu identidad en el cielo',
      parrafos: (nombre, conCarta, modalidad, urlAgenda, urlCarta) => [
        nombre ? `Hola, ${nombre}:` : 'Hola:',
        '¡Gracias por inscribirte a <em>Tu identidad en el cielo</em>! Ya tengo tus datos.',
        conCarta ? 'Te mando adjunta tu carta natal, calculada con los datos que me pasaste (fecha, hora y lugar de nacimiento). Revisá que estén bien: si algo no coincide, respondé este mail y la corrijo.' : '',
        urlCarta ? `Podés verlo en mi calculadora de cartas online: <a href="${urlCarta}">sebabru.com/cartas</a>` : '',
        modalidad === 'Online'
          ? 'Unite a la reunión de Zoom con este enlace:<br><a href="https://us02web.zoom.us/j/87111385793?pwd=upJRRWmCEdancwG80rDo6u9QKKPSIo.1">https://us02web.zoom.us/j/87111385793?pwd=upJRRWmCEdancwG80rDo6u9QKKPSIo.1</a><br>Meeting ID: 871 1138 5793<br>Passcode: Astro2025'
          : modalidad === 'Presencial'
            ? `Pedile la información sobre cómo llegar a Clari: ${AGENDA_WHATSAPP_CLARI}.`
            : '',
        `Para datos del pago podés escribirle a Clari al ${AGENDA_WHATSAPP_CLARI}.`,
        '¡Nos vemos pronto!<br>Seba',
      ].filter(Boolean),
    },
  },
  consultas: {
    hoja: 'Consultas',
    // Las consultas van a su propia planilla, no a la de las inscripciones.
    // Se resuelve al atender el pedido, no al cargar el archivo: asi, si la
    // variable no esta, se nota con un error en vez de escribir en la
    // planilla de las inscripciones.
    spreadsheetEnv: 'SHEETS_SPREADSHEET_CONSULTAS',
    etiquetaFecha: 'Fecha del pedido',
    // Seba le agrega columnas propias a esta hoja, asi que cada valor se
    // ubica por el titulo de su columna (ver asegurarHojaInscripcion).
    columnasPorEncabezado: true,
    columnaCarta: 'Carta',
    columnasFijas: { Regalo: 'No' },
    nombreEvento: 'Consulta astrológica',
    // La utm si, la pregunta "como llegaste" no: Seba la quiso solo en las
    // formaciones. Ojo que las dos consultas (esta y la regalada) escriben en
    // la MISMA hoja, asi que las dos listas tienen que llevar lo mismo o los
    // titulos de la fila 1 no coincidirian.
    camposFinales: [CAMPO_NOVEDADES, ...CAMPOS_UTM],
    brevoLista: 'consultas',
    campos: [
      { key: 'nombre', label: 'Nombre', maxLen: 200, requerido: true },
      { key: 'telefono', label: 'Teléfono', maxLen: 50, requerido: true },
      { key: 'email', label: 'Email', maxLen: 200, requerido: true },
      { key: 'fechaNacimiento', label: 'Fecha de nacimiento', maxLen: 20, requerido: true },
      { key: 'horaNacimiento', label: 'Hora de nacimiento', maxLen: 20, requerido: true },
      { key: 'lugarNacimiento', label: 'Lugar de nacimiento', maxLen: 200, requerido: true },
      { key: 'modalidad', label: 'Modalidad', maxLen: 20, requerido: true, opciones: ['Presencial', 'Online'] },
      { key: 'lugarCumpleanos', label: 'Dónde pasó el cumpleaños', maxLen: 200 },
      { key: 'comentario', label: 'Algo más que quiera que sepamos', maxLen: 2000 },
    ],
    carta: { para: 'sebruz@gmail.com', grupo: 'Consultas' },
    // Despues de este formulario se elige el dia y la hora en
    // /consultas/agenda/ (ver el bloque AGENDA DE CONSULTAS).
    agenda: true,
    asuntoAviso: v => asuntoDeAviso(['Nueva inscripción', v.modalidad, v.nombre]),
    confirmacion: {
      asunto: 'Tu consulta astrológica',
      parrafos: (nombre, conCarta, modalidad, urlAgenda, urlCarta) => parrafosDeConsulta(
        nombre, conCarta, modalidad, urlAgenda,
        'Recibimos tu pedido de consulta y ya tenemos tus datos.', urlCarta
      ),
    },
  },

  // La consulta que alguien regala: quien la recibe solo carga sus datos.
  // Va a la misma hoja que las demas, marcada en la columna Regalo, para que
  // la agenda se lea de un solo lado. Nada de precios ni de pago: eso ya lo
  // arreglo quien la regalo.
  'consultas-regalo': {
    hoja: 'Consultas',
    spreadsheetEnv: 'SHEETS_SPREADSHEET_CONSULTAS',
    etiquetaFecha: 'Fecha del pedido',
    columnasPorEncabezado: true,
    columnaCarta: 'Carta',
    columnasFijas: { Regalo: 'Sí' },
    nombreEvento: 'Consulta regalada',
    // La misma lista que 'consultas': comparten la hoja.
    camposFinales: [CAMPO_NOVEDADES, ...CAMPOS_UTM],
    brevoLista: 'consultas',
    campos: [
      { key: 'nombre', label: 'Nombre', maxLen: 200, requerido: true },
      { key: 'telefono', label: 'Teléfono', maxLen: 50, requerido: true },
      { key: 'email', label: 'Email', maxLen: 200, requerido: true },
      { key: 'fechaNacimiento', label: 'Fecha de nacimiento', maxLen: 20, requerido: true },
      { key: 'horaNacimiento', label: 'Hora de nacimiento', maxLen: 20, requerido: true },
      { key: 'lugarNacimiento', label: 'Lugar de nacimiento', maxLen: 200, requerido: true },
      { key: 'modalidad', label: 'Modalidad', maxLen: 20, requerido: true, opciones: ['Presencial', 'Online'] },
      { key: 'lugarCumpleanos', label: 'Dónde pasó el cumpleaños', maxLen: 200 },
      { key: 'regalaQuien', label: 'Quién la regaló', maxLen: 200 },
      { key: 'comentario', label: 'Algo más que quiera que sepamos', maxLen: 2000 },
    ],
    carta: { para: 'sebruz@gmail.com', grupo: 'Consultas' },
    agenda: true,
    // El "(regalo)" al final para no confundirla con una consulta paga.
    asuntoAviso: v => `${asuntoDeAviso(['Nueva inscripción', v.modalidad, v.nombre])} (regalo)`,
    confirmacion: {
      asunto: 'Tu consulta astrológica',
      parrafos: (nombre, conCarta, modalidad, urlAgenda, urlCarta) => parrafosDeConsulta(
        nombre, conCarta, modalidad, urlAgenda,
        'Recibimos tus datos para la consulta que te regalaron: está todo listo de tu lado.', urlCarta
      ),
    },
  },
};

// Las cuatro formaciones se suman despues de armar la tabla, y no adentro,
// porque formacionDeAnio lee de ella la cuenta donde se guardan las cartas.
// El formId de cada una es su cursoId.
for (const f of FORMACIONES_ESCUELA) {
  FORMULARIOS_INSCRIPCION[f.cursoId] = formacionDeAnio(f);
}

// Carta de una inscripcion para la calculadora (sebabru.com/cartas): con
// el lugar elegido en el buscador del formulario (coordenadas y zona
// horaria ya resueltas). Si algo no cierra, devuelve null y la inscripcion
// sigue igual (queda en la planilla y en el mail).
function cartaDeInscripcion(valores, lugar, grupo) {
  const f = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(valores.fechaNacimiento || '');
  const h = /^(\d{2}):(\d{2})$/.exec(valores.horaNacimiento || '');
  if (!f || !h || !lugar || typeof lugar !== 'object') return null;
  const [, d, m, a] = f;
  const fecha = new Date(Date.UTC(+a, +m - 1, +d));
  if (fecha.getUTCMonth() !== +m - 1 || fecha.getUTCDate() !== +d || +a < 1800) return null;
  if (+h[1] > 23 || +h[2] > 59) return null;
  const lat = Number(lugar.lat);
  const lon = Number(lugar.lon);
  const zona = sanitizeTexto(lugar.zona, 64);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (!/^[A-Za-z0-9_+\-/]+$/.test(zona)) return null;
  const texto = (k, n) => sanitizeTexto(lugar[k], n) || undefined;
  const datosLugar = Object.fromEntries(Object.entries({
    nombre: texto('nombre', 200), provincia: texto('provincia', 200), pais: texto('pais', 3),
    paisNombre: texto('paisNombre', 100), lat, lon, zona,
  }).filter(([, v]) => v !== undefined));
  return {
    nombre: (valores.nombre || '').slice(0, 60),
    fecha: `${a}-${m}-${d}`,
    hora: `${h[1]}:${h[2]}`,
    lugar: datosLugar,
    correccion: null,
    eleccion: 0,
    tipo: 'natal',
    grupo: grupo.slice(0, 60),
    guardada: new Date().toISOString(),
  };
}

const _uidPorEmail = new Map();
async function guardarCartaInscripcion(config, carta) {
  if (!_uidPorEmail.has(config.carta.para)) {
    _uidPorEmail.set(config.carta.para, (await admin.auth().getUserByEmail(config.carta.para)).uid);
  }
  const uid = _uidPorEmail.get(config.carta.para);
  await _db.collection('tucarta_usuarios').doc(uid).collection('cartas').add(carta);
}

// Enlace a la calculadora con esta carta ya calculada: el mismo fragmento
// que arma pdfDeCarta, pero con #carta=, que la abre en la calculadora con
// los textos de Sol, Luna y Ascendente desplegados (ver abrirEnlace en
// tucarta/ui/app.js). Va en el mail de confirmacion, al lado del PDF: el
// adjunto es una imagen y esto se puede recorrer.
//
// Dos cosas que no se pueden tocar sin romperlo:
//   - base64url, no base64: el lector de la calculadora es
//     /^#(hoja|carta)=([A-Za-z0-9_-]+)/ y el relleno "=" no entra en esa
//     clase (base64url de Node tampoco lo escribe).
//   - la utm va en el query, antes del "#", que es donde la lee origen.js.
//
// Los datos de nacimiento viajan en el fragmento, que no llega al servidor
// ni queda en ningun log. Si queda en la casilla de la persona, que es suya.
function enlaceDeCartaEnLaCalculadora(carta) {
  const { nombre, fecha, hora, lugar } = carta;
  const b64 = Buffer.from(JSON.stringify({ nombre, fecha, hora, lugar })).toString('base64url');
  return `https://sebabru.com/cartas/?utm_source=mail&utm_medium=carta#carta=${b64}`;
}

// PDF de una carta natal, igual a la impresion de la calculadora: abre
// sebabru.com/cartas/#hoja=... en un Chrome del servidor y la imprime. Las
// librerias se cargan recien aca (son pesadas y el resto de las funciones
// no las usa). CHROME_LOCAL: un Chrome de la compu, para probar.
async function pdfDeCarta(carta) {
  const chromium = require('@sparticuz/chromium');
  const puppeteer = require('puppeteer-core');
  const { nombre, fecha, hora, lugar } = carta;
  const hoja = Buffer.from(JSON.stringify({ nombre, fecha, hora, lugar })).toString('base64url');
  const url = `${process.env.CARTAS_URL || 'https://sebabru.com/cartas/'}#hoja=${hoja}`;
  const browser = await puppeteer.launch({
    args: process.env.CHROME_LOCAL ? [] : chromium.args,
    defaultViewport: { width: 1000, height: 1400 },
    executablePath: process.env.CHROME_LOCAL || await chromium.executablePath(),
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForFunction('window.hojaLista || window.hojaError', { timeout: 60000 });
    const error = await page.evaluate('window.hojaError');
    if (error) throw new Error(`La hoja no se pudo armar: ${error}`);
    await page.emulateMediaType('print');
    return Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  } finally {
    await browser.close();
  }
}

let _sheetsClient;
function getSheetsClient() {
  if (_sheetsClient) return _sheetsClient;
  const auth = new JWT({
    email: process.env.SHEETS_CLIENT_EMAIL,
    key: (process.env.SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  // @googleapis/sheets es grande y solo lo usan los formularios: se carga
  // aca, no al cargar el archivo.
  const { sheets: sheetsApi } = require('@googleapis/sheets');
  _sheetsClient = sheetsApi({ version: 'v4', auth });
  return _sheetsClient;
}

// Crea la pestaña (con fila de encabezados) si todavia no existe en el
// documento -- asi sumar un formulario nuevo no requiere crear la hoja a mano.
// Devuelve los titulos que tiene la fila 1, que es lo que usa el modo
// columnasPorEncabezado para saber en que columna va cada valor.
// Lo que esta funcion ya averiguo en esta instancia, para no volver a
// preguntarselo a Sheets en cada envio. Se cachean dos cosas, y solo dos,
// porque son las que no pueden cambiar a nuestras espaldas:
//
//   - que la pestana existe: nadie borra una pestana con datos adentro;
//   - que fila 1 ya tiene los encabezados que escribimos nosotros, en las
//     hojas que NO son columnasPorEncabezado (ahi la fila 1 es toda nuestra).
//
// Los titulos de una hoja columnasPorEncabezado NO se cachean a proposito:
// Seba le agrega columnas a mano a la de consultas, y si una columna nueva
// entra en el medio, cachear las posiciones significaria escribir valores en
// la columna equivocada. Ese values.get de la fila 1 se paga siempre.
const _hojasVistas = new Set();
const _encabezadosEscritos = new Map();

// En que planilla escribe un formulario. Un formulario puede traer la suya
// por variable de entorno (consultas), fija en la config, o caer en la de
// las inscripciones.
function planillaDeFormulario(config) {
  return (config.spreadsheetEnv && process.env[config.spreadsheetEnv])
    || config.spreadsheet || process.env.SHEETS_SPREADSHEET_ID;
}

// El id del pedido, escrito en su propia columna de la planilla. Es lo que
// permite encontrar la fila de alguien sin depender de en que numero de fila
// quedo: ver filaDelPedido, mas abajo.
const AGENDA_COL_PEDIDO = 'ID del pedido';

// Los titulos de la fila 1, en el orden en que se armaron siempre: la fecha,
// los campos del formulario, la columna Carta, las columnas fijas y recien
// al final los campos "finales". Ese orden importa: un campo nuevo del
// formulario no tiene que correr ninguna columna que ya tenga datos.
//
// Esta funcion existe porque ahora la fila la escribe el trigger, no el
// endpoint: los dos tienen que estar de acuerdo en los titulos.
function encabezadosDeFormulario(config) {
  const encabezados = [
    config.etiquetaFecha || 'Fecha de inscripción',
    ...config.campos.map(c => c.label),
  ];
  if (config.columnaCarta) encabezados.push(config.columnaCarta);
  for (const titulo of Object.keys(config.columnasFijas || {})) encabezados.push(titulo);
  for (const c of config.camposFinales || []) encabezados.push(c.label);
  // Solo los formularios que usan la agenda: son los unicos cuya fila hay
  // que volver a encontrar despues, para escribirle el dia y la hora.
  if (config.agenda) encabezados.push(AGENDA_COL_PEDIDO);
  return encabezados;
}

function filaDeFormulario(config, titulos, valores, estadoCarta, ahora, pedidoId) {
  const etiquetaFecha = config.etiquetaFecha || 'Fecha de inscripción';
  if (config.columnasPorEncabezado) {
    // Cada valor va en la columna que lleva su titulo, sin importar en que
    // posicion quedo: asi la hoja se puede reordenar o ampliar a mano.
    const porTitulo = { [etiquetaFecha]: ahora };
    for (const c of config.campos) porTitulo[c.label] = valores[c.key] || '';
    if (config.columnaCarta) porTitulo[config.columnaCarta] = estadoCarta;
    Object.assign(porTitulo, config.columnasFijas || {});
    for (const c of config.camposFinales || []) porTitulo[c.label] = valores[c.key] || '';
    if (config.agenda) porTitulo[AGENDA_COL_PEDIDO] = pedidoId || '';
    return titulos.map(t => (t in porTitulo ? porTitulo[t] : ''));
  }
  const fila = [ahora, ...config.campos.map(c => valores[c.key] || '')];
  if (config.columnaCarta) fila.push(estadoCarta);
  fila.push(...Object.values(config.columnasFijas || {}));
  fila.push(...(config.camposFinales || []).map(c => valores[c.key] || ''));
  if (config.agenda) fila.push(pedidoId || '');
  return fila;
}

// La cola de la planilla. Dos trabajos distintos:
//   tipo 'inscripcion' -> agrega la fila de un formulario
//   tipo 'sesion'      -> escribe el dia y la hora de un turno
// La vacia el trigger escribirFilaPlanilla. Como encolarMail y
// encolarContactoBrevo, nunca tira: una inscripcion no se cae porque Sheets
// este de mal humor.
async function encolarFilaPlanilla(datos) {
  try {
    // Igual que encolarMail y encolarContactoBrevo: con id, el documento se
    // llama asi, y un trigger que se repite reescribe este en vez de pedir
    // una segunda fila. Una fila duplicada en la planilla no se nota.
    const { id, ...resto } = datos;
    const destino = id
      ? _db.collection('filas_planilla').doc(String(id))
      : _db.collection('filas_planilla').doc();
    await destino.set({
      ...resto,
      // Explicito y no ausente, por lo mismo que en encolarPadron:
      // where('escrito','==',null) NO matchea un documento donde el campo no
      // existe. Sin esto, una fila que agota los reintentos del trigger no la
      // encuentra ninguna consulta y revisarPendientes no la puede ver: la
      // fila de la planilla se pierde y nadie se entera.
      escrito: null,
      creado: new Date().toISOString(),
    });
  } catch (error) {
    functions.logger.error('No se pudo encolar la fila de la planilla:', error.message);
  }
}

// -------------------------------------------------------
// EL PADRON DE LA ESCUELA
//
// Una fila por persona por curso, en `padron`, que sobrevive al borrado de
// `valores` que hace procesarPendiente al terminar: hasta ahora la unica
// copia de una inscripcion quedaba en la planilla de Google.
//
// El id es {cursoId}__{mail en minuscula} y no un autoId. El trigger que lo
// escribe corre con retry y es at-least-once, asi que un id derivado hace la
// escritura idempotente por construccion -- el mismo mecanismo que ya usan
// los cuatro efectos de procesarPendiente. Y el mail es la clave de union
// con usuarios/{email} y con Brevo.
// -------------------------------------------------------
const PADRON_PENDIENTE_DIAS = 90;

function mailNormalizado(valor) {
  return String(valor || '').trim().toLowerCase();
}

// Sin tildes y en minuscula, para ordenar y para encontrar un duplicado
// escrito distinto. Nunca se muestra: para eso esta `nombre`, tal como lo
// escribio la persona.
function nombreNormalizado(valor) {
  return String(valor || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .trim().toLowerCase().replace(/\s+/g, ' ');
}

// La clave de una fila. Sin mail (el alta a mano de alguien que se anoto por
// telefono) se deriva del nombre y es estable, asi cargarlo dos veces no
// hace dos filas. El separador es '__' y ningun cursoId lo contiene, asi que
// partir en el primero seria inequivoco -- aunque nadie parsea el id:
// cursoId y emailNorm van repetidos como campos.
function claveDePadron(cursoId, emailNorm, nombre) {
  if (emailNorm) return `${cursoId}__${emailNorm}`;
  const base = nombreNormalizado(nombre).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'sin-nombre';
  const hash = crypto.createHash('sha256').update(`${cursoId}|${base}`).digest('hex').slice(0, 6);
  return `${cursoId}__sinmail-${base.slice(0, 40)}-${hash}`;
}

// La cola del padron. Como encolarFilaPlanilla, encolarMail y
// encolarContactoBrevo: un solo set() y nunca tira. Lo fragil (leer la
// config, normalizar, mergear) lo hace el trigger, que reintenta por dias y
// deja un documento a la vista.
async function encolarPadron(datos) {
  try {
    const { id, ...resto } = datos;
    const destino = id
      ? _db.collection('padron_pendientes').doc(String(id))
      : _db.collection('padron_pendientes').doc();
    await destino.set({
      ...resto,
      // Explicito y no ausente: where('escrito','==',null) NO matchea un
      // documento donde el campo no existe, y es por eso que filas_planilla
      // hoy no se puede barrer asi. Con esto revisarPendientes lo ve.
      escrito: null,
      creado: new Date().toISOString(),
      // Adentro hay mail, telefono y datos de nacimiento, asi que no se
      // queda para siempre. El TTL sobre `expira` se habilita a mano, igual
      // que el de datos_sin_procesar (ver CLAUDE.md).
      expira: admin.firestore.Timestamp.fromMillis(
        Date.now() + PADRON_PENDIENTE_DIAS * 24 * 60 * 60 * 1000),
    });
  } catch (error) {
    functions.logger.error('No se pudo encolar la fila del padrón:', error.message);
    // Un logger.error no le avisa a nadie. Si ni siquiera se pudo encolar,
    // los datos de la persona se guardan crudos y sale un mail.
    await custodiar({
      endpoint: 'padron',
      motivo: 'no_se_encolo',
      gravedad: 'grave',
      datos: { cursoId: datos.cursoId, formId: datos.formId, valores: datos.valores },
      contacto: { email: (datos.valores || {}).email, nombre: (datos.valores || {}).nombre },
    });
  }
}

// Las columnas de un curso, derivadas de la config de su formulario. Se
// escriben una sola vez, la primera vez que entra alguien: desde la etapa 2
// Seba puede agregar columnas propias desde el panel, y por eso el valor de
// cada una vive en `campos[key]` y nunca como campo de primer nivel (agregar
// una columna no tiene que migrar ningun documento).
function columnasDeFormulario(config) {
  const fijos = ['nombre', 'telefono', 'email', 'fechaNacimiento', 'horaNacimiento', 'lugarNacimiento'];
  const columnas = [];
  let orden = 0;
  for (const c of [...(config.campos || []), ...(config.camposFinales || [])]) {
    if (fijos.includes(c.key)) continue;
    columnas.push({
      key: c.key,
      label: c.label,
      tipo: c.opciones ? 'opciones' : (c.maxLen > 200 ? 'nota' : 'texto'),
      opciones: c.opciones || [],
      orden: orden++,
      oculta: false,
    });
  }
  return columnas;
}

async function asegurarHojaInscripcion(sheets, spreadsheetId, nombreHoja, encabezados, porEncabezado) {
  const clave = spreadsheetId + '|' + nombreHoja;

  // El spreadsheets.get trae la metadata del documento entero y es la
  // llamada mas cara de las tres: solo se usa para saber si la pestana
  // existe, asi que una vez por instancia alcanza.
  let existe = _hojasVistas.has(clave);
  if (!existe) {
    const meta = await sheets.spreadsheets.get({ spreadsheetId });
    existe = (meta.data.sheets || []).some(s => s.properties.title === nombreHoja);
    if (existe) _hojasVistas.add(clave);
  }

  if (existe) {
    if (porEncabezado) {
      // Modo para hojas que alguien mas edita a mano: la fila 1 no se pisa.
      // Solo se agregan al final los titulos que falten, asi las columnas
      // propias que haya agregado (donde sea) quedan intactas.
      const filaUno = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${nombreHoja}!1:1` });
      const actuales = (filaUno.data.values && filaUno.data.values[0]) || [];
      const faltan = encabezados.filter(t => !actuales.includes(t));
      if (!faltan.length) return actuales;
      const todos = [...actuales, ...faltan];
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${nombreHoja}!A1`,
        valueInputOption: 'RAW',
        requestBody: { values: [todos] },
      });
      return todos;
    }
    // Si el formulario sumo campos, los titulos de la fila 1 se ponen al dia
    // (los campos nuevos van al final, asi que las columnas viejas no se mueven).
    // Si ya los escribimos en esta instancia y son los mismos, no hay nada
    // que poner al dia: esta fila 1 es nuestra, no la toca nadie mas.
    const firma = JSON.stringify(encabezados);
    if (_encabezadosEscritos.get(clave) === firma) return encabezados;
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${nombreHoja}!A1`,
      valueInputOption: 'RAW',
      requestBody: { values: [encabezados] },
    });
    _encabezadosEscritos.set(clave, firma);
    return encabezados;
  }
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: { requests: [{ addSheet: { properties: { title: nombreHoja } } }] },
  });
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${nombreHoja}!A1`,
    valueInputOption: 'RAW',
    requestBody: { values: [encabezados] },
  });
  _hojasVistas.add(clave);
  if (!porEncabezado) _encabezadosEscritos.set(clave, JSON.stringify(encabezados));
  return encabezados;
}

exports.registrarInscripcion = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  // La trampa para bots: un campo que esta fuera de la pantalla y que una
  // persona no ve. Si viene lleno, se contesta como si todo hubiera salido
  // bien y no se hace nada -- y NO se custodia, porque no hay dato de nadie
  // que cuidar y la bandeja de pendientes se llenaria de basura (ver
  // CLAUDE.md). Los formularios de las formaciones lo mandan; los de
  // consultas no lo tienen y les da igual.
  if (sanitizeTexto(req.body?.hp, 200)) {
    functions.logger.info('Inscripción descartada por el honeypot', {
      formId: sanitizeTexto(req.body?.formId, 100),
    });
    return res.json({ ok: true });
  }

  // La decision se toma aca, como siempre. Lo que se posterga es solo
  // anotar el envio en el contador: eso viaja abajo, junto con la escritura
  // del pedido, en vez de ser un viaje propio a Firestore. Ver mirarRitmo.
  // De donde venia esta persona: lo que public/origen.js le guardo al
  // aterrizar. Se lee una sola vez y se usa en dos lados -- la custodia, que
  // ya lo hacia, y las tres columnas utm, que son nuevas.
  const origenDelPedido = sanitizeOrigen(req.body?.origen);

  // Lo que la persona escribio, listo para custodiar en cualquier rechazo.
  // Este es el formulario mas largo del sitio (diez campos, con fecha, hora y
  // lugar de nacimiento, y se llena en el celular): perderlo es perder cinco
  // minutos de trabajo ajeno y, casi siempre, a la persona.
  const loQueEscribio = () => ({
    formId: sanitizeTexto(req.body?.formId, 100),
    campos: req.body?.campos,
    lugar: req.body?.lugar,
    origen: origenDelPedido,
  });
  const quienEs = () => ({
    email: sanitizeTexto(req.body?.campos?.email, 200).toLowerCase(),
    nombre: sanitizeTexto(req.body?.campos?.nombre, 200),
  });

  const ritmo = await mirarRitmo('registrarInscripcion', req, 10);
  if (!ritmo.ok) {
    await custodiar({
      endpoint: 'registrarInscripcion', motivo: 'rate_limit', gravedad: 'normal',
      datos: loQueEscribio(), contacto: quienEs(), req,
    });
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  // A partir del 5to envio desde la misma IP (en la ventana de 10 min de
  // checkRateLimit), pedimos un captcha de Cloudflare Turnstile resuelto.
  // Los primeros 4 pasan libres para no molestar a quien se equivoca en el
  // formulario o se anota con un amigx desde la misma conexion. Eran 2, y en
  // un wifi compartido eso se llenaba con dos personas: la tercera tenia que
  // resolver el captcha y, si lo tenia bloqueado por una extension, se
  // quedaba afuera.
  //
  // verificarTurnstile es la proyeccion estricta de evaluarTurnstile: pasa
  // solo 'ok'. Un false aca puede ser un token forjado, un token que no
  // llego, o un secreto mal desplegado — los tres siguen cerrando este
  // formulario, que es lo que corresponde para una inscripcion.
  const intentos = req._intentos || 1;
  if (intentos > 4) {
    const veredictoCaptcha = await evaluarTurnstile(sanitizeTexto(req.body?.captchaToken, 2000), req);
    if (veredictoCaptcha.estado !== 'ok') {
      // Un token forjado es un bot y no se custodia: es lo que mantiene la
      // bandeja legible. Lo demas (sin token, secreto mal desplegado) puede
      // ser perfectamente una persona con un bloqueador.
      if (veredictoCaptcha.estado !== 'rechazado') {
        await custodiar({
          endpoint: 'registrarInscripcion',
          motivo: `captcha_${veredictoCaptcha.estado}`,
          gravedad: veredictoCaptcha.estado === 'sin_config' ? 'grave' : 'normal',
          datos: loQueEscribio(), contacto: quienEs(), req,
        });
      }
      return res.status(400).json({ error: 'captcha_requerido' });
    }
  }

  const formId = sanitizeTexto(req.body?.formId, 100);
  const config = FORMULARIOS_INSCRIPCION[formId];
  if (!config) {
    // Un formId que no existe es casi siempre un deploy a medias nuestro, no
    // alguien jugando: del otro lado hay un formulario lleno.
    await custodiar({
      endpoint: 'registrarInscripcion', motivo: 'formulario_no_reconocido', gravedad: 'grave',
      datos: loQueEscribio(), contacto: quienEs(), req,
    });
    return res.status(400).json({ error: 'Formulario no reconocido.' });
  }

  const camposRecibidos = (req.body?.campos && typeof req.body.campos === 'object') ? req.body.campos : {};
  const valores = {};
  for (const campo of [...config.campos, ...(config.camposFinales || [])]) {
    // Un campo `delServidor` es una columna que calculamos nosotros: lo que
    // mande el navegador para esa clave se ignora.
    if (campo.delServidor) continue;
    const valor = sanitizeTexto(camposRecibidos[campo.key], campo.maxLen);
    if (campo.requerido && !valor) {
      return res.status(400).json({ error: `Falta el campo obligatorio: ${campo.label}` });
    }
    // Las `opcionesViejas` son textos que el formulario ya no ofrece pero que
    // una pagina cacheada todavia puede mandar: se aceptan tal como vinieron.
    if (campo.opciones && valor
        && !campo.opciones.includes(valor)
        && !(campo.opcionesViejas || []).includes(valor)) {
      return res.status(400).json({ error: `Elegí una opción en: ${campo.label}` });
    }
    valores[campo.key] = valor;
  }

  // LA UTM LA PONE EL SERVIDOR
  // Son campos `delServidor`, asi que el bucle de arriba ni los miro: lo que
  // el navegador mande para estas claves se ignora. El valor sale del
  // `origen` del pedido, que ya viene saneado a campos fijos y texto corto.
  // Solo las tres que pidio Seba: `gclid`, la landing y la fecha siguen
  // viviendo en `compras` y no hacen falta como columna del padron.
  if (origenDelPedido) {
    valores.utmSource = origenDelPedido.source || '';
    valores.utmMedium = origenDelPedido.medium || '';
    valores.utmCampaign = origenDelPedido.campaign || '';
  }

  // EL CUPON LO VALIDA EL SERVIDOR, NO EL NAVEGADOR
  // La pagina ya le mostro a la persona un cartel con el porcentaje, pero eso
  // es cortesia: lo que queda escrito en el padron tiene que salir de
  // `codigos_descuento` y no de lo que vino en el POST. Un codigo que no
  // valida no corta nada -- queda anotado tal como lo escribio, con la marca
  // de que no validó, y lo mira Seba.
  if (valores.codigoDescuento) {
    valores.codigoDescuento = valores.codigoDescuento.toUpperCase();
    const cupon = await validarCodigo(valores.codigoDescuento, config.padron?.cursoId || formId);
    valores.descuentoCodigo = cupon ? `${cupon.descuento}%` : 'no validó';
  }

  // El enlace al agendador, si el formulario lo usa. Se arma despues de
  // escribir la fila y viaja en la respuesta para que el formulario muestre
  // el boton "Elegi el dia y la hora".
  let urlAgenda = null;

  try {
    // La planilla ya no se escribe aca. Era el segundo costo del envio (dos
    // a cinco segundos contra la API de Sheets, a veces cuatro viajes) y es
    // una fila que lee Seba, no quien se esta inscribiendo. Se encola en
    // filas_planilla y la escribe el trigger escribirFilaPlanilla.
    //
    // Del entorno si se sigue desconfiando aca mismo, que no cuesta nada: si
    // el formulario declara su propia planilla por variable de entorno y esa
    // variable no llego al deploy, antes la fila caia en silencio en la
    // planilla de las inscripciones y aparecia en otro lado con un 200 de
    // respuesta. Eso tiene que fallar, y tiene que fallar a la vista.
    if (config.spreadsheetEnv && !process.env[config.spreadsheetEnv]) {
      throw new Error(`Falta ${config.spreadsheetEnv} en el entorno de la función (formulario ${formId})`);
    }
    if (!planillaDeFormulario(config)) throw new Error(`Falta la planilla del formulario ${formId}`);

    // La carta se arma antes de encolar la fila, asi la planilla dice si
    // salio sola o si hay que hacerla a mano (pasa cuando el lugar de
    // nacimiento no esta en el buscador y la persona lo escribe igual). Es
    // calculo, no I/O: no suma espera.
    const carta = config.carta ? cartaDeInscripcion(valores, req.body?.lugar, config.carta.grupo) : null;
    const estadoCarta = carta ? 'Sí' : 'No: el lugar no se eligió de la lista';
    // hour12:false: sin eso el es-AR de Node escribe las 15:50 como "03:50",
    // sin AM/PM. Es la fecha que va a la planilla y a padron.alta, y la que
    // despues parsea fechaDeAlta() en el panel para ordenar por Alta.
    const ahora = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour12: false });

    // Y aca esta todo lo que queda del camino critico: UNA escritura.
    //
    // Antes eran dos viajes a Firestore en fila: primero el pedido de la
    // agenda (habia que esperarlo porque su id va en la respuesta) y recien
    // despues las otras cuatro escrituras. Ahora el id se saca con .doc(),
    // que lo arma la libreria SIN ir a la red, asi que el enlace de la
    // agenda se puede firmar antes de escribir y todo entra en una sola
    // escritura. De ahi en adelante trabaja un trigger.
    //
    // El piso es este y no se puede bajar: en una function v1 la instancia
    // se congela despues del res.send(), asi que contestar sin haber
    // guardado nada no seria "procesarlo despues", seria perderlo.
    const pendiente = {
      formId,
      valores,
      carta,
      estadoCarta,
      ahora,
      // La marca que el trigger mira para saber que esto es una inscripcion
      // sin procesar.
      pendiente: true,
      creado: new Date().toISOString(),
    };

    let ref;
    if (config.agenda) {
      // Paso 2 de una consulta: elegir el dia y la hora en
      // /consultas/agenda/. Esto se escribe como el pedido mismo y no en una
      // coleccion aparte a proposito: pedidoDeAgenda hace un get() de
      // agenda_pedidos y contesta token_invalido si no existe, asi que si el
      // pedido lo creara el trigger, quien aprieta "Elegi el dia y la hora"
      // enseguida se encontraria la agenda cerrada.
      ref = _db.collection('agenda_pedidos').doc();
      urlAgenda = urlDeAgenda(ref.id);
      Object.assign(pendiente, {
        origen: 'formulario',
        nombre: valores.nombre || '',
        email: valores.email || '',
        telefono: valores.telefono || '',
        modalidad: valores.modalidad || '',
        // La escribe escribirFilaPlanilla cuando la fila quede en la hoja.
        filaPlanilla: null,
        turnoId: null,
        urlAgenda,
      });
    } else {
      // Los formularios sin agenda (las inscripciones a cursos) no tienen
      // pedido: su carga va a su propia coleccion, que atiende el mismo
      // trigger.
      ref = _db.collection('inscripciones_pendientes').doc();
    }

    // Las dos escrituras que quedan, juntas: el pedido y la anotacion del
    // contador de ritmo, que se decidio arriba y se anota aca.
    //
    // La del contador se traga su error a proposito. Si tirara, el catch de
    // abajo contestaria 500 con el pedido ya escrito y el trigger
    // procesandolo igual: la persona veria un error, lo mandaria de nuevo y
    // se inscribiria dos veces. Un contador de abuso no puede tirar abajo
    // una inscripcion.
    await Promise.all([
      ref.set(pendiente),
      ritmo.anotar().catch(error => {
        functions.logger.error('No se pudo anotar el envio en el contador:', error.message);
      }),
    ]);

    functions.logger.info('Inscripción recibida', {
      formId, id: ref.id, coleccion: config.agenda ? 'agenda_pedidos' : 'inscripciones_pendientes',
    });
    return res.status(200).json({ ok: true, agenda: urlAgenda });

  } catch (error) {
    // Aca caen las dos variables de entorno que faltan (la planilla del
    // formulario) y cualquier fallo de la escritura. Las tres son nuestras, y
    // hasta ahora se llevaban puesto el formulario entero: diez campos que la
    // persona ya peleo, incluido el lugar de nacimiento.
    functions.logger.error('Error en registrarInscripcion:', error.message);
    const guardado = await custodiar({
      endpoint: 'registrarInscripcion',
      motivo: 'no_se_pudo_registrar',
      gravedad: 'grave',
      datos: { ...loQueEscribio(), valores, error: error.message },
      contacto: quienEs(),
      req,
    });
    // Si se pudo custodiar, la inscripcion NO se perdio: se completa a mano.
    // Decirle "probá de nuevo" seria pedirle que escriba todo otra vez para
    // chocarse con el mismo error.
    if (guardado) {
      return res.status(200).json({
        ok: true,
        estado: 'pendiente',
        aviso: 'Recibimos tus datos. Hubo un problema de nuestro lado al procesarlos, así que lo terminamos a mano y te escribimos por mail.',
      });
    }
    return res.status(500).json({ error: 'No se pudo registrar la inscripción. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// enviarCartaInscripcion: el mail de confirmacion a quien se inscribe,
// con su carta natal en PDF. Se dispara con cada envio que deja
// registrarInscripcion en envios_carta. Si no hay carta (no eligio el lugar
// de la lista) o el PDF falla, la confirmacion sale igual, sin el adjunto, y
// a Seba le llega un aviso para mandarla a mano.
// -------------------------------------------------------
const { onDocumentCreated } = require('firebase-functions/v2/firestore');

exports.enviarCartaInscripcion = onDocumentCreated({
  document: 'envios_carta/{id}',
  database: 'cursos',
  region: 'us-central1',
  memory: '2GiB',
  timeoutSeconds: 120,
  maxInstances: 3,
}, async (event) => {
  ensureInit();
  const envio = event.data?.data();
  const config = FORMULARIOS_INSCRIPCION[envio?.formId];
  if (!envio || !config?.confirmacion) return;

  let pdf = null;
  let motivo = envio.carta ? '' : 'no eligió el lugar de la lista';
  if (envio.carta) {
    try {
      pdf = await pdfDeCarta(envio.carta);
    } catch (error) {
      motivo = error.message;
      functions.logger.error('No se pudo armar el PDF de la carta:', error.message);
    }
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
  });
  const nombre = escapeHtml((envio.nombre || '').split(' ')[0]);
  // El cuarto dato es el enlace al agendador: va en el mail para quien
  // cerro la pestaña antes de elegir el dia. El quinto es el enlace a la
  // calculadora, y sale de envio.carta y NO de pdf a proposito: cuando el
  // PDF falla, la persona se queda sin nada de su carta, y ese es justo el
  // caso donde el enlace mas sirve.
  const urlCarta = envio.carta ? enlaceDeCartaEnLaCalculadora(envio.carta) : null;
  const parrafos = config.confirmacion.parrafos(nombre, Boolean(pdf), envio.modalidad, envio.urlAgenda || null, urlCarta);
  // Este trigger corre SIN retry: si el envio falla, no hay segunda vuelta.
  // Antes el fallo se iba por el aire y lo unico que lo nombraba era el
  // resumen diario, mirando los documentos con enviado en null. Ahora se
  // custodia: la persona se inscribio y no recibio nada, asi que es grave y
  // avisa siempre — dos inscripciones sin confirmar son dos problemas, no un
  // problema agrupado.
  try {
    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: envio.email,
      subject: config.confirmacion.asunto,
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        ${parrafos.map((p) => `<p>${p}</p>`).join('')}
        ${pieDeMail()}
      </div>`,
      text: textoDeParrafos(parrafos),
      attachments: pdf ? [{
        filename: `Carta natal - ${(envio.nombre || 'Tu carta').replace(/[^\p{L}\p{N} .-]/gu, '').trim() || 'Tu carta'}.pdf`,
        content: pdf,
        contentType: 'application/pdf',
      }] : [],
    });
  } catch (error) {
    functions.logger.error('No se pudo mandar la confirmación de la inscripción:', error.message);
    await custodiar({
      endpoint: 'enviarCarta',
      motivo: 'confirmacion_no_enviada',
      gravedad: 'grave',
      avisarSiempre: true,
      datos: {
        formId: envio.formId, email: envio.email, nombre: envio.nombre,
        modalidad: envio.modalidad || null, conCarta: Boolean(pdf),
        error: String(error.message).slice(0, 500),
      },
      contacto: { email: envio.email, nombre: envio.nombre },
    });
    // Se sigue tirando: el documento queda con enviado en null, que es lo que
    // lo deja visible en revisarPendientes. Marcarlo enviado seria mentir.
    throw error;
  }

  if (!pdf) {
    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: AVISOS_INSCRIPCION,
      subject: `Confirmación sin carta — ${config.nombreEvento}`,
      html: `<p>A ${escapeHtml(envio.nombre)} (${escapeHtml(envio.email)}) le llegó la confirmación de la inscripción <strong>sin</strong> la carta en PDF: ${escapeHtml(motivo)}. Mandásela a mano.</p>`,
    });
  }
  await event.data.ref.update({ enviado: new Date().toISOString(), conCarta: Boolean(pdf), motivo: motivo || null });
  functions.logger.info('Confirmación enviada', { formId: envio.formId, conCarta: Boolean(pdf) });
});

// -------------------------------------------------------
// fijarClaimsAdmin: la calculadora de cartas (tucarta) usa esto para que el
// "modo admin" (importar la planilla de inscripciones) deje de depender
// solo de un chequeo en el JS del navegador. El cliente manda su propio ID
// token; acá se verifica server-side y, si el email verificado está en
// ADMINS_TUCARTA, se deja el custom claim {admin:true} puesto en esa
// cuenta. Cualquier cuenta puede llamar esto, pero solo puede marcarse a sí
// misma -- nunca a otra.
// -------------------------------------------------------
const ADMINS_TUCARTA = ADMINS_PANEL;

exports.fijarClaimsAdmin = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  // Era el unico endpoint de escritura sin tope, y cada llamada verifica un
  // ID token y puede escribir un custom claim.
  if (!(await checkRateLimit('fijarClaimsAdmin', req, 30))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión.' });
  }

  const authHeader = req.headers.authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!idToken) return res.status(401).json({ error: 'Falta el token de sesión.' });

  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(idToken);
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  // El email_verified es del 28/11/2026. El comentario de arriba decia
  // "si el email verificado esta en ADMINS_TUCARTA" desde siempre, pero el
  // codigo nunca lo miraba: y esta es la funcion que OTORGA el claim
  // {admin:true}, o sea la que le abre adminAgenda a una cuenta. Era el
  // lugar donde menos podia faltar.
  const esAdminTucarta = ADMINS_TUCARTA.includes((decoded.email || '').toLowerCase())
    && decoded.email_verified === true;
  if (esAdminTucarta && decoded.admin !== true) {
    await admin.auth().setCustomUserClaims(decoded.uid, { admin: true });
  }
  return res.status(200).json({ admin: esAdminTucarta });
});
// -------------------------------------------------------
// Respaldo del buscador de lugares
// -------------------------------------------------------
// El indice de sebabru.com/cartas tiene Argentina, Uruguay y España enteros
// y del resto del mundo solo las localidades de mas de 1000 habitantes. Un
// paraje o un pueblito chico de afuera no aparece. Cuando el buscador local
// no encuentra nada, el formulario pregunta aca y nosotros le preguntamos a
// GeoNames, que es de donde sale el indice: asi un resultado de afuera se ve
// igual que uno de adentro.
//
// Sin GEONAMES_USER en el .env la funcion contesta vacio: el buscador queda
// exactamente como estaba.

// En Argentina la zona horaria va por provincia (zone.tab), no por el
// poligono que usa GeoNames. Es la misma tabla que arma el indice local, y
// tiene que seguir igual: si no, la misma persona obtendria dos cartas
// distintas segun por que camino encontro su lugar.
const ZONA_AR_GEONAMES = {
  '01': 'Buenos_Aires', '07': 'Buenos_Aires',
  '05': 'Cordoba', '21': 'Cordoba', '22': 'Cordoba', '03': 'Cordoba',
  '09': 'Cordoba', '14': 'Cordoba', '08': 'Cordoba', '06': 'Cordoba',
  '17': 'Salta', '11': 'Salta', '15': 'Salta', '16': 'Salta',
  '10': 'Jujuy', '24': 'Tucuman', '02': 'Catamarca', '04': 'Catamarca',
  '12': 'La_Rioja', '18': 'San_Juan', '13': 'Mendoza', '19': 'San_Luis',
  '20': 'Rio_Gallegos', '23': 'Ushuaia'
};

// El mismo orden que el indice local: primero el publico de la casa.
const PRIORIDAD_PAIS = { AR: 3, UY: 2, ES: 1 };

// Poblados (PPL*) y parajes (LCTY). Afuera quedan cerros, arroyos, estancias
// y las localidades historicas o abandonadas.
const CODIGOS_LUGAR = /^(PPL|PPLA|PPLA2|PPLA3|PPLA4|PPLC|PPLF|PPLG|PPLL|PPLS|PPLX|STLMT|LCTY)$/;

const cacheLugares = new Map(); // texto buscado -> { hora, lugares }
const CACHE_LUGARES_MAX = 500;
const CACHE_LUGARES_MS = 24 * 60 * 60 * 1000;

function lugarDeGeoNames(g) {
  if (!g || !CODIGOS_LUGAR.test(g.fcode || '')) return null;
  const lat = Number(g.lat);
  const lon = Number(g.lng);
  const zonaGeo = g.timezone && g.timezone.timeZoneId;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !zonaGeo) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  let zona = zonaGeo;
  if (g.countryCode === 'AR') {
    const z = ZONA_AR_GEONAMES[g.adminCode1];
    if (!z) return null; // Antartida: sin provincia, no sabemos la zona
    zona = 'America/Argentina/' + z;
  }
  if (!/^[A-Za-z0-9_+\-/]+$/.test(zona)) return null;

  return {
    nombre: sanitizeTexto(g.name, 200),
    provincia: sanitizeTexto(g.adminName1 || '', 200),
    pais: sanitizeTexto(g.countryCode || '', 3),
    paisNombre: sanitizeTexto(g.countryName || '', 100),
    lat: Math.round(lat * 1e4) / 1e4,
    lon: Math.round(lon * 1e4) / 1e4,
    zona,
    poblacion: Number(g.population) || 0,
  };
}

// Avisa que GeoNames dejo de atender (cuota agotada, o la cuenta sin
// habilitar). Como el error se repite en cada consulta hasta que se arregla,
// manda un solo mail cada 6 horas y no uno por intento.
const AVISO_GEONAMES_CADA_MS = 6 * 60 * 60 * 1000;

async function avisarGeoNamesCaido(estado) {
  try {
    const ref = _db.collection('avisos').doc('geonames');
    const puedeAvisar = await _db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const ahora = Date.now();
      if (snap.exists && (ahora - (snap.data().ultimo || 0)) < AVISO_GEONAMES_CADA_MS) return false;
      tx.set(ref, { ultimo: ahora, mensaje: estado.message || '', codigo: estado.value ?? null });
      return true;
    });
    if (!puedeAvisar) return;

    // Esto corre adentro de buscarLugar, que es el typeahead del lugar de
    // nacimiento: se dispara mientras la persona escribe. Mandar el mail en
    // linea le cobraba el handshake con Gmail a una tecla. A la cola.
    await mails.encolarMail(_db, {
      para: AVISOS_INSCRIPCION,
      asunto: 'El buscador de lugares se quedó sin respaldo',
      motivo: 'geonames-caido',
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        <p>GeoNames dejó de contestar, así que el buscador de los formularios
        volvió a funcionar solo con el índice propio: los parajes y los pueblos
        chicos de afuera no van a aparecer hasta que se normalice.</p>
        <p>Los formularios siguen andando. Quien no encuentre su lugar lo va a
        mandar igual, y esos pedidos quedan con <strong>Carta: No</strong> en la
        planilla para hacerlos a mano.</p>
        <p>Lo que contestó GeoNames:<br><em>${escapeHtml(estado.message || 'sin mensaje')}</em></p>
        <p>Si es la cuota por hora, se arregla solo. Si se repite seguido, hay
        que revisar el tope por IP o pasar a una cuenta paga.</p>
      </div>`,
    });
  } catch (error) {
    // Avisar es lo secundario: si falla, no rompemos la busqueda.
    functions.logger.error('No se pudo avisar que GeoNames no atiende:', error.message);
  }
}

// Los paises que la gente agrega al final de la ciudad. No es una lista de
// paises del mundo: es la lista de lo que se tipea en ESTE formulario.
const PAISES_AL_FINAL = new Set([
  'argentina', 'uruguay', 'chile', 'paraguay', 'bolivia', 'peru', 'brasil',
  'brazil', 'colombia', 'venezuela', 'ecuador', 'mexico', 'espana', 'italia',
  'francia', 'alemania', 'estados unidos', 'eeuu', 'usa', 'cuba', 'costa rica',
  'guatemala', 'panama', 'republica dominicana', 'puerto rico', 'portugal',
  'inglaterra', 'reino unido', 'canada', 'australia', 'israel', 'ar',
]);

// Saca el pais del final de la busqueda.
//
// GeoNames se consulta con name_startsWith, que matchea el NOMBRE del lugar:
// "Cordoba, Argentina" no empieza ningun nombre y devuelve cero. Y es peor que
// cero, porque el indice local del formulario matchea la palabra "Argentina"
// adentro de otros nombres y ofrece Malvinas Argentinas, Villa Argentina y La
// Argentina: parece que anda y ofrece el lugar equivocado.
//
// Se saca SOLO el pais, nunca la provincia: "Rosario, Santa Fe" tiene que
// seguir funcionando, y funciona porque Santa Fe no esta en la lista.
// Medido el 28/11/2026: ciudad sola anda, ciudad+provincia anda,
// ciudad+pais daba 0.
function sinPais(q) {
  const limpio = String(q || '').trim();
  // Sin tildes y sin mayusculas, solo para comparar.
  const plano = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  // Con coma: el ultimo tramo es el candidato.
  if (limpio.includes(',')) {
    const tramos = limpio.split(',');
    const ultimo = plano(tramos[tramos.length - 1]);
    if (PAISES_AL_FINAL.has(ultimo) && tramos.length > 1) {
      return tramos.slice(0, -1).join(',').trim() || limpio;
    }
    return limpio;
  }

  // Sin coma: "Cordoba Argentina". Se prueban las ultimas dos palabras y la
  // ultima, para cubrir "Estados Unidos" y "Costa Rica".
  const palabras = limpio.split(/\s+/);
  for (const n of [2, 1]) {
    if (palabras.length <= n) continue;
    const cola = plano(palabras.slice(-n).join(' '));
    if (PAISES_AL_FINAL.has(cola)) return palabras.slice(0, -n).join(' ').trim();
  }
  return limpio;
}

exports.buscarLugar = functions.https.onRequest(async (req, res) => {
  ensureInit();
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');

  const usuario = process.env.GEONAMES_USER;
  const q = sanitizeTexto(req.query.q, 80);
  // Sin cuenta configurada, o con menos de 3 letras, no hay respaldo: el
  // buscador local sigue siendo el unico, como antes.
  if (!usuario || !q || q.length < 3) return res.json({ lugares: [] });

  const clave = q.toLowerCase();
  const guardado = cacheLugares.get(clave);
  if (guardado && Date.now() - guardado.hora < CACHE_LUGARES_MS) {
    return res.json({ lugares: guardado.lugares });
  }

  // GeoNames da 1.000 consultas por hora para todo el sitio, asi que una
  // sola IP no puede llevarselas puestas. Llenar el formulario gasta una o
  // dos: 30 cada 10 minutos deja margen de sobra y frena a un bot enseguida.
  // Pasarse no rompe nada: se pierde el respaldo, no el formulario.
  if (!await checkRateLimit('buscarLugar', req, 30)) {
    return res.status(429).json({ lugares: [] });
  }

  try {
    const params = new URLSearchParams({
      name_startsWith: sinPais(q),
      maxRows: '20',
      style: 'FULL',
      lang: 'es',
      orderby: 'relevance',
      username: usuario,
    });
    // Poblados y parajes (el resto lo filtra CODIGOS_LUGAR).
    params.append('featureClass', 'P');
    params.append('featureClass', 'L');

    // Si GeoNames tarda, no dejamos esperando a la persona: el formulario
    // se queda con lo que ya tenia.
    const corte = AbortSignal.timeout(5000);
    const r = await fetch(`http://api.geonames.org/searchJSON?${params}`, { signal: corte });
    if (!r.ok) throw new Error('GeoNames respondio ' + r.status);
    const data = await r.json();

    if (data.status) {
      // Cuota agotada o cuenta sin habilitar. El buscador sigue andando con
      // el indice local, asi que nadie se daria cuenta: por eso avisamos.
      functions.logger.error('GeoNames no atendio', data.status);
      await avisarGeoNamesCaido(data.status);
      return res.json({ lugares: [] });
    }

    const lugares = (data.geonames || [])
      .map(lugarDeGeoNames)
      .filter(Boolean)
      .sort((a, b) =>
        (PRIORIDAD_PAIS[b.pais] || 0) - (PRIORIDAD_PAIS[a.pais] || 0) ||
        b.poblacion - a.poblacion)
      .slice(0, 8)
      .map(({ poblacion, ...l }) => l);

    if (cacheLugares.size >= CACHE_LUGARES_MAX) cacheLugares.clear();
    cacheLugares.set(clave, { hora: Date.now(), lugares });
    return res.json({ lugares });
  } catch (error) {
    functions.logger.error('No se pudo preguntar a GeoNames:', error.message);
    return res.json({ lugares: [] });
  }
});

// -------------------------------------------------------
// suscribir: el alta a la newsletter desde el formulario del sitio, con
// doble opt-in. Brevo guarda el contacto sin confirmar y lo mete en la
// lista recien cuando la persona hace clic en el mail que le llega, asi la
// lista solo tiene direcciones de gente que quiso estar (y que existe).
//
// Es el unico lugar que le habla a Brevo en linea, porque aca Brevo ES el
// flujo: sin el no hay nada que contestar. Igual tiene plan B, abajo.
// -------------------------------------------------------

const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// De donde se puede suscribir alguien. Es una lista cerrada a proposito:
// el atributo ORIGEN de Brevo no puede ser texto libre que venga del
// navegador.
const ORIGENES_SUSCRIPCION = new Set([
  'home', 'lunanueva', 'lunallena', 'kit', 'links', 'suscribirse', 'formulario',
  'ebook', 'cartas', 'signos',
]);

// -------------------------------------------------------
// Los topes de gasto y la medicion de suscribir.
//
// Ningun limite por IP acota el gasto real, porque para el que abusa la IP
// es gratis: en IPv6 cada direccion de un /64 es un balde nuevo. Lo unico
// que lo acota es un contador global, y hace falta porque suscribir manda
// mail en linea y el plan gratis de Brevo son 300 por dia.
//
// OJO: hasta el 06/12/2026 este comentario decia que esos 300 los compartian
// "las confirmaciones de compra", y de ahi salia un tope de 50. Es FALSO y se
// comprobo rastreando los cuatro unicos lugares que llaman a
// brevo.enviarConPlantilla: los cuatro son suscripcion o ebook. Los
// transaccionales (compras, accesos, la carta en PDF, los titulos) van por
// nodemailer/Gmail, que es una cuota aparte -- Workspace, 2000 por dia,
// confirmado por Seba el 06/12/2026. O sea que el tope viejo usaba un sexto
// del cupo por un motivo que no existia.
// -------------------------------------------------------

// Todo el cupo de Brevo, porque todo el cupo es de la suscripcion.
//
// Pasado el tope no se rechaza a nadie: el alta se encola y la persona queda
// suscrita, pero NO sale el mail. Y eso importa mas de lo que parece, porque
// el enlace al ebook vive solo en esa plantilla: de ahi en adelante quien
// vino por el libro lee "revisa tu casilla" y el libro no llega. Si alguna
// vez se vuelve a bajar este numero, es eso lo que se esta decidiendo.
//
// Con el tope en 300 este contador deja de ser un colchon y pasa a avisar
// justo cuando Brevo ya esta rechazando por su cuenta. Lo que choca de verdad
// un dia viral es el newsletter: una campania grande y las altas del dia
// comparten estos 300. La salida sin codigo es el plan Starter de Brevo
// (~USD 9 al mes, 5000 mails al mes), que cambia el tope diario por un cupo
// mensual; ese dia habria que subir este numero tambien.
const TOPE_MAILS_SUSCRIBIR_DIA = 300;

// La respuesta del alta, una sola vez y compartida. Tiene que ser IDENTICA
// en todas las salidas buenas — alta nueva, ya suscrito, honeypot, carril
// con confirmacion, tope por direccion y tope diario. Si alguna difiere,
// aunque sea en una palabra, quien quiera abusar distingue los carriles y
// elige el barato.
const RESPUESTA_ALTA = { ok: true, estado: 'suscrito' };

// Cuantas altas se aceptan por DIRECCION. La ventana es de un dia y no de
// diez minutos porque llenarle la casilla a un tercero es paciente.
const TOPE_POR_DIRECCION = 3;
const VENTANA_POR_DIRECCION = 24 * 60 * 60 * 1000;

// A donde manda Brevo a la persona despues del clic de confirmacion. No es
// opcional: /contacts/doubleOptinConfirmation contesta 400 "Redirection url
// is missing" si no va, y ese 400 es permanente, asi que el trigger no lo
// reintenta y el alta se pierde en silencio. Es lo que paso entre el 21/11 y
// el 25/11/2026: dos personas afuera de la lista mientras la pagina les
// decia que revisaran su casilla.
//
// Lleva utm porque es un clic que llega de un mail y hasta el 05/12/2026
// entraba como trafico directo. El formato es el del resto del sitio
// (minusculas, sin espacios): ver public/links/index.html.
const URL_CONFIRMADO = 'https://sebabru.com/suscribirse/?confirmado=1&utm_source=mail&utm_medium=confirmacion&utm_campaign=alta';

// La vuelta del carril del ebook es la pagina del libro, y no es un detalle
// de presentacion: ES la entrega. El boton del mail confirma la suscripcion y
// el redirectionUrl deja a la persona leyendo, todo en un clic. Si se cambia
// la direccion del libro, se cambia aca.
//
// El #ebook va AL FINAL, despues de los parametros: el fragmento corta la
// URL, asi que al reves las utm quedarian adentro del fragmento y Analytics
// no las veria. Es la misma trampa que el #podcast de /links/.
const URL_CONFIRMADO_EBOOK = 'https://sebabru.com/tu-identidad-en-el-cielo/?utm_source=mail&utm_medium=confirmacion&utm_campaign=ebook#ebook';

function diaDeHoy() {
  return new Date().toISOString().slice(0, 10);
}

// La clave del tope por direccion va HASHEADA. claveRateLimit dejaria el mail
// casi legible en el nombre del documento, y un nombre de documento no se
// borra cuando se borra el contenido.
function claveDireccion(email) {
  return 'mail_' + crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex').slice(0, 32);
}

// La IP en los logs va hasheada. La cruda ya se guarda en "suscripciones",
// donde tiene una finalidad declarada (la constancia del consentimiento); en
// un log tiene otra retencion y otra finalidad. El hash igual sirve para lo
// unico que hace falta: contar conexiones distintas y ver una misma pegandole
// a muchas direcciones.
function ipHasheada(req) {
  const ip = ipDelPedido(req);
  if (!ip) return '';
  const sal = process.env.BAJA_SECRET || process.env.TITULO_SECRET || 'sin-sal';
  return crypto.createHmac('sha256', sal).update(ip).digest('hex').slice(0, 10);
}

// El user agent en categorias, no crudo: el crudo es una huella digital y lo
// unico que hace falta saber es si quien cae es la gente de celular.
function claseDeUa(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua) return 'sin-ua';
  if (/bot|crawler|spider|curl|python|wget|headless/i.test(ua)) return 'bot-declarado';
  if (/Mobi|Android|iPhone|iPad/i.test(ua)) return 'movil';
  return 'escritorio';
}

// Una linea por cada decision de suscribir, con nombre de evento estable
// para poder filtrarla en Cloud Logging, y el mismo conteo duplicado en
// Firestore. Lo de Firestore no es redundante: sobrevive a los 30 dias de
// retencion del log, se lee de un vistazo, y es el MISMO documento que hace
// de contador para el tope diario, asi que es una sola escritura.
//
// Hasta ahora no quedaba rastro de ningun rechazo, y por eso no habia forma
// de saber si esto le pasaba a cuatro personas por mes o al cuarenta por
// ciento. Nunca tira: una metrica no puede romper un alta.
async function anotarDecisionSuscribir(datos) {
  const { resultado, captcha, req, origen, dominio, mando } = datos;
  try {
    functions.logger.info('suscribir_decision', {
      evento: 'suscribir_decision',
      resultado,
      captcha: captcha ? captcha.estado : 'sin-evaluar',
      captchaCodigos: captcha ? captcha.codigos : [],
      captchaMs: captcha ? captcha.ms : 0,
      origen: origen || '',
      dominio: dominio || '',   // SOLO el dominio, nunca la parte local
      intentos: req._intentos || 0,
      ipHash: ipHasheada(req),
      uaClase: claseDeUa(req),
    });
  } catch (_) { /* un log que falla no es motivo de nada */ }

  try {
    const campos = {
      [`r_${resultado}`]: admin.firestore.FieldValue.increment(1),
      total: admin.firestore.FieldValue.increment(1),
    };
    if (mando) campos.mails = admin.firestore.FieldValue.increment(1);
    await _db.collection('metricas_suscribir').doc(diaDeHoy()).set(campos, { merge: true });
  } catch (error) {
    functions.logger.error('No se pudo anotar la métrica de suscripción:', error.message);
  }
}

// Cuantos mails lleva mandados hoy el formulario de suscripcion. Si la
// lectura falla devuelve 0 a proposito: un problema de Firestore no puede
// cerrar el formulario, que es exactamente el error que estamos arreglando.
async function mailsDeSuscripcionHoy() {
  try {
    const doc = await _db.collection('metricas_suscribir').doc(diaDeHoy()).get();
    return Number(doc.exists ? doc.data().mails : 0) || 0;
  } catch (error) {
    functions.logger.error('No se pudo leer el tope diario de suscripción:', error.message);
    return 0;
  }
}

// Que mail sale al darse de alta. Casi siempre la bienvenida; desde la
// pagina del regalo, el que lleva al libro — ahi la persona no vino a
// suscribirse, vino por el ebook, y recibir una bienvenida en su lugar
// seria no darle lo que le prometimos.
function plantillaDeAlta(origen) {
  if (origen === 'ebook' && process.env.BREVO_EBOOK_TEMPLATE_ID) {
    return process.env.BREVO_EBOOK_TEMPLATE_ID;
  }
  return process.env.BREVO_BIENVENIDA_TEMPLATE_ID;
}

// Lo mismo, pero para el carril con confirmacion: que plantilla de doble
// opt-in le toca a cada origen, y a donde cae despues del clic.
//
// El ebook tiene las dos cosas propias, y es lo que lo devuelve al carril. Su
// plantilla confirma Y lleva al libro con el mismo boton, porque el
// redirectionUrl del pedido deja a la persona en la pagina del libro. Hasta
// el 25/11/2026 el ebook estaba excluido del carril justamente por no tener
// esto: confirmar daba el alta y el regalo no llegaba nunca.
//
// Devuelve null si falta la plantilla de ese origen. Quien llama cierra la
// puerta, igual que con la general: un carril degradado sin su control no es
// un carril degradado.
function confirmacionDeAlta(origen) {
  if (origen === 'ebook') {
    return process.env.BREVO_DOI_EBOOK_TEMPLATE_ID
      ? { plantilla: process.env.BREVO_DOI_EBOOK_TEMPLATE_ID, volverA: URL_CONFIRMADO_EBOOK }
      : null;
  }
  return process.env.BREVO_DOI_TEMPLATE_ID
    ? { plantilla: process.env.BREVO_DOI_TEMPLATE_ID, volverA: URL_CONFIRMADO }
    : null;
}

// Cuantas veces se le reenvia el libro a una misma direccion que ya esta en
// la lista. El tope es lo que evita que el formulario del ebook sirva para
// llenarle la casilla a un tercero: tres alcanzan para el soporte real ("no
// me llego", "lo borre sin querer") y cortan el abuso.
const TOPE_REENVIOS_EBOOK = 3;

// El reenvio del libro a quien ya estaba suscrito. Es la excepcion a la
// regla de no mandar un segundo mail de alta, y existe porque en el ebook el
// mail no es una cortesia: el enlace al libro vive SOLO en esa plantilla, asi
// que sin mail la persona no recibe lo que vino a pedir.
//
// Devuelve que paso, para dejarlo anotado. Nunca tira: un fallo de Brevo no
// puede cambiar la respuesta, que tiene que ser siempre la misma (ver el
// comentario de la rama en suscribir).
async function reenviarEbook(email, nombre) {
  let envios = 0;
  try {
    const doc = await _db.collection('suscripciones').doc(email).get();
    envios = Number(doc.exists ? doc.data().ebook_envios : 0) || 0;
  } catch (error) {
    functions.logger.error('No se pudieron leer los envíos del ebook:', error.message);
    return 'error_lectura';
  }

  if (envios >= TOPE_REENVIOS_EBOOK) return 'tope';

  try {
    await brevo.enviarConPlantilla({
      email,
      nombre,
      templateId: plantillaDeAlta('ebook'),
      params: { baja: urlDeBaja(email) },
      headers: cabecerasDeBaja(email),
    });
  } catch (error) {
    functions.logger.error('No se pudo reenviar el ebook:', error.message);
    return 'error_envio';
  }

  // El contador se guarda despues del envio: si el mail no salio, el intento
  // no gasta uno de los tres.
  try {
    await _db.collection('suscripciones').doc(email).set({
      ebook_envios: admin.firestore.FieldValue.increment(1),
    }, { merge: true });
  } catch (error) {
    functions.logger.error('No se pudo anotar el reenvío del ebook:', error.message);
  }

  return 'reenviado';
}

// Los dominios de correo que usa casi todo el mundo. OJO: no es una lista de
// errores, es la lista de lo CORRECTO, y de ahi sale la sugerencia. Es el
// mecanismo al reves de DOMINIOS_TIPEADOS, y los dos hacen falta (ver el
// comentario de dominioParecido).
const DOMINIOS_CONOCIDOS = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.ar', 'hotmail.es',
  'outlook.com', 'outlook.com.ar', 'outlook.es', 'live.com', 'live.com.ar',
  'yahoo.com', 'yahoo.com.ar', 'yahoo.es', 'icloud.com', 'me.com', 'mac.com',
  'proton.me', 'protonmail.com', 'aol.com', 'gmx.com', 'zoho.com', 'mail.com',
  'fibertel.com.ar', 'speedy.com.ar', 'arnet.com.ar', 'ciudad.com.ar',
];

// Distancia de edicion con transposiciones (Damerau-Levenshtein restringido).
// Contar la transposicion no es un lujo: "gmial" por "gmail" es un dedo
// cruzado, o sea UN error, y en la distancia comun cuesta 2. Sin eso, el typo
// mas comun de todos se quedaba afuera del tope.
function distanciaDeEdicion(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + costo);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

const TOPE_PARECIDO = 2;

// El dominio conocido mas parecido a uno que NO recibe correo, o null.
//
// POR QUE ES SEGURO SER GENEROSO CON EL TOPE, Y POR QUE SOLO ACA
//
// A dos cambios de "gmail.com" hay dominios reales: "mail.com" esta a uno.
// Preguntar "parece gmail.com?" sobre cualquier direccion daria falsos
// positivos todo el tiempo. Lo que lo vuelve seguro es DONDE se llama: solo
// cuando dominioRecibeCorreo() ya dijo que no, o sea sobre un dominio que no
// puede recibir un mail. "mail.com" tiene MX y nunca llega hasta aca. Y
// sobre un dominio roto una sugerencia nunca es peor que el mensaje general:
// la persona ve un boton y lo ignora si no es lo que quiso escribir.
//
// Por eso NO reemplaza a DOMINIOS_TIPEADOS: esa tabla atrapa los typos que
// SI tienen MX, porque alguien los registro justamente para aprovechar el
// error ("gmail.co", "hotmail.co"). Los dos mecanismos cubren casos
// distintos y ninguno sobra.
function dominioParecido(dominio) {
  // Un dominio que ya esta en la lista de los correctos es correcto, aunque
  // hoy no conteste: no se le sugiere otro. Sin esto, un "me.com" caido
  // proponia "mac.com".
  if (DOMINIOS_CONOCIDOS.includes(dominio)) return null;
  let mejor = null;
  let mejorDistancia = Infinity;
  for (const conocido of DOMINIOS_CONOCIDOS) {
    const d = distanciaDeEdicion(dominio, conocido);
    if (d > 0 && d < mejorDistancia) { mejorDistancia = d; mejor = conocido; }
  }
  return mejorDistancia <= TOPE_PARECIDO ? mejor : null;
}

// Los errores de tipeo mas comunes en el dominio. No se rechaza la
// direccion: se le ofrece la correccion, que es lo que salva la
// suscripcion.
const DOMINIOS_TIPEADOS = {
  'gmail.con': 'gmail.com', 'gmai.com': 'gmail.com', 'gmial.com': 'gmail.com',
  'gmail.co': 'gmail.com', 'gmail.cm': 'gmail.com', 'gamil.com': 'gmail.com',
  'hotmial.com': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'hotmai.com': 'hotmail.com',
  'yahoo.co': 'yahoo.com', 'outlook.con': 'outlook.com', 'icloud.con': 'icloud.com',
};

// Verifica que el dominio del mail tenga servidores de correo. Es lo que
// reemplaza al doble opt-in para atajar los rebotes: una direccion mal
// tipeada como "gmial.com" no tiene MX, asi que se rechaza en el momento y
// la persona la corrige. Los rebotes duros son lo que hace que Brevo
// suspenda una cuenta, asi que esta es la defensa principal.
//
// Si la consulta falla o tarda, deja pasar: mejor un contacto de mas que
// trabar a alguien por un problema de DNS nuestro.
async function dominioRecibeCorreo(dominio) {
  if (!dominio) return false;
  try {
    const mx = await Promise.race([
      dnsPromesas.resolveMx(dominio),
      // 1,5 s: una consulta de MX que tarda mas que eso no va a contestar,
      // y mientras tanto la persona espera con el boton en Enviando...
      new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('timeout')), 1500)),
    ]);
    return Array.isArray(mx) && mx.length > 0;
  } catch (error) {
    // El dominio no existe: error de tipeo seguro.
    if (error.code === 'ENOTFOUND' || error.code === 'NXDOMAIN') return false;

    // ENODATA: el dominio existe pero no tiene MX. Pasa con los dominios
    // registrados para aprovechar errores de tipeo, como gmial.com. El
    // estandar permite caer al registro A cuando no hay MX, asi que antes
    // de rechazar miramos si hay alguno: si tampoco hay, no hay forma de
    // que reciba correo.
    if (error.code === 'ENODATA') {
      try {
        const direcciones = await dnsPromesas.resolve4(dominio).catch(() => dnsPromesas.resolve6(dominio));
        return Array.isArray(direcciones) && direcciones.length > 0;
      } catch (_) {
        return false;
      }
    }

    // Timeout, servidor caido, lo que sea: no sabemos, no bloqueamos.
    functions.logger.warn('No pude revisar el correo del dominio', { dominio, error: error.code || error.message });
    return true;
  }
}

exports.suscribir = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  // Lo que se necesita para poder anotar cada decision. El mail se lee aca
  // solo para quedarse con el dominio (la parte local NO va a los logs); la
  // validacion sigue estando donde estaba.
  const emailCrudo = sanitizeTexto(req.body?.email, 200).toLowerCase();
  const dominioLog = emailCrudo.includes('@') ? emailCrudo.split('@')[1] : '';
  const origenPedido = sanitizeTexto(req.body?.origen, 40);
  // La utm con la que esta persona llego al sitio. Se lee una sola vez y se
  // usa en tres lados: la custodia, el atributo UTM de Brevo y -- desde el
  // 05/12/2026 -- la constancia de `suscripciones`, que es la copia nuestra.
  const utmPedido = sanitizeOrigen(req.body?.utm);
  const origen = ORIGENES_SUSCRIPCION.has(origenPedido) ? origenPedido : 'otro';
  let veredicto = null;
  const decidir = (resultado, extra) => anotarDecisionSuscribir({
    resultado, captcha: veredicto, req, origen, dominio: dominioLog, ...(extra || {}),
  });

  // Las ramas que cortan antes de anotarPedido() no dejan el mail en ningun
  // lado: la metrica cuenta el rechazo pero no guarda a quien. Para un
  // formulario de un solo campo eso es, justamente, perder la direccion.
  const guardarLoQueDejo = (motivo, gravedad) => custodiar({
    endpoint: 'suscribir', motivo, gravedad: gravedad || 'normal',
    datos: {
      email: emailCrudo, nombre: sanitizeTexto(req.body?.nombre, 100),
      origen, utm: utmPedido,
    },
    contacto: { email: emailCrudo, nombre: sanitizeTexto(req.body?.nombre, 100) },
    req,
  });

  // Eran 5 cada 10 minutos, y eso daba falsos positivos reales: en un wifi
  // compartido, una oficina o una red movil con NAT, varias personas salen
  // por la misma IP y la sexta se comia un error. Subirlo no le cambia nada
  // a un bot, que rota IPs igual; el gasto lo acota el tope diario.
  if (!(await checkRateLimit('suscribir', req, 15))) {
    await decidir('rechazado_rate_ip');
    await guardarLoQueDejo('rate_limit');
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  // Honeypot: un campo que la persona no ve y que los bots llenan igual. Se
  // contesta que salio todo bien y no se hace nada, asi el bot no aprende
  // que fue descubierto.
  if (sanitizeTexto(req.body?.hp, 200)) {
    await decidir('honeypot');
    return res.status(200).json(RESPUESTA_ALTA);
  }

  // El captcha desde el primer envio, al contrario de registrarInscripcion,
  // que deja pasar los cuatro primeros. Un formulario de un campo es el
  // blanco favorito de los bots de listas, y el widget invisible no molesta
  // a nadie.
  //
  // Pero ahora el veredicto tiene cuatro estados y solo uno es un rechazo.
  // Ver evaluarTurnstile: no hay token no quiere decir que sea un bot,
  // quiere decir que no sabemos — y la respuesta a no saber es pedir una
  // confirmacion, no cerrar la puerta.
  veredicto = await evaluarTurnstile(sanitizeTexto(req.body?.captchaToken, 2000), req);
  if (veredicto.estado === 'rechazado') {
    await decidir('rechazado_captcha');
    return res.status(400).json({ error: 'captcha_requerido' });
  }
  const conConfirmacion = veredicto.estado !== 'ok';

  const email = emailCrudo;
  if (!EMAIL_VALIDO.test(email)) {
    await decidir('rechazado_email');
    return res.status(400).json({ error: 'email_invalido' });
  }

  const [parte, dominio] = email.split('@');
  if (DOMINIOS_TIPEADOS[dominio]) {
    await decidir('rechazado_typo');
    return res.status(400).json({
      error: 'email_sospechoso',
      sugerencia: `${parte}@${DOMINIOS_TIPEADOS[dominio]}`,
    });
  }

  if (req.body?.consentimiento !== true) {
    // El widget manda el consentimiento siempre, asi que si falta es un
    // problema nuestro y del otro lado hay una direccion valida.
    await decidir('rechazado_consentimiento');
    await guardarLoQueDejo('sin_consentimiento', 'grave');
    return res.status(400).json({ error: 'consentimiento_requerido' });
  }

  // La barrera contra las direcciones que no existen. Ojo con lo que NO
  // hace: mira el dominio, no la direccion, asi que cualquier cosa arroba
  // gmail.com pasa. Sirve contra los errores de tipeo, no contra un bot.
  // Va despues del captcha para que nadie pueda usar el endpoint como un
  // escaner de dominios.
  if (!(await dominioRecibeCorreo(dominio))) {
    // Casi siempre es un typo que la tabla de DOMINIOS_TIPEADOS no cubre.
    // Se custodia igual que antes, pase lo que pase: la sugerencia es una
    // ayuda, no una garantia de que la persona la acepte.
    await guardarLoQueDejo('dominio_sin_correo');

    // Si el dominio se parece a uno de verdad, se lo decimos con nombre y
    // apellido en vez de "revisa lo que va despues de la arroba". La
    // respuesta es la misma que la de DOMINIOS_TIPEADOS a proposito: el
    // formulario ya sabe pintar esa sugerencia con el boton "Si, usar ese",
    // asi que esto no pide tocar el frontend.
    const parecido = dominioParecido(dominio);
    if (parecido) {
      await decidir('rechazado_mx_sugerido');
      return res.status(400).json({
        error: 'email_sospechoso',
        sugerencia: `${parte}@${parecido}`,
      });
    }

    await decidir('rechazado_mx');
    return res.status(400).json({ error: 'dominio_sin_correo', dominio });
  }

  // El tope por direccion, que es el que corta el llenarle la casilla a un
  // tercero. La rama "ya_suscrito" de mas abajo ya evita el segundo mail de
  // bienvenida, pero el reenvio del ebook es la excepcion y este tope es lo
  // que la cierra; ademas sobrevive a que alguien toque esa rama.
  //
  // Contesta 200 con el cuerpo del exito, NUNCA 429: un 429 por direccion
  // seria un oraculo para averiguar si un mail ajeno ya se intento
  // suscribir. Mismo criterio que la rama "ya_suscrito".
  if (!(await checkRateLimit('suscribir_mail', req, TOPE_POR_DIRECCION, {
    clave: claveDireccion(email), ventanaMs: VENTANA_POR_DIRECCION,
  }))) {
    await decidir('tope_mail');
    return res.status(200).json(RESPUESTA_ALTA);
  }

  const nombre = sanitizeTexto(req.body?.nombre, 100);

  // Como se dio el consentimiento, para poder distinguirlos despues. Decia
  // 'doi-sitio' por el doble opt-in, que se saco el 2026-11-12: ya no hay
  // paso de confirmacion, asi que el valor mentia.
  //
  // En el regalo del ebook el consentimiento es el intercambio: la persona
  // sabe que deja su mail para recibir el libro y queda en la lista, y lo
  // apreta a proposito. Queda anotado distinto porque es un trato distinto,
  // y si alguna vez hay que revisar de donde salio una direccion, importa.
  const atributos = {
    ORIGEN: origen,
    UTM: utmComoTexto(utmPedido),
    FECHA_ALTA: brevo.fechaBrevo(new Date()),
    CONSENTIMIENTO: origen === 'ebook' ? 'canje-ebook' : 'boton-sitio',
  };

  // La constancia del consentimiento queda tambien de este lado, no solo en
  // Brevo: con fecha, origen e IP. Es lo que prueba de donde salio cada
  // direccion si alguna vez alguien pregunta, y sobrevive a un cambio de
  // proveedor de mailing.
  const ip = ipDelPedido(req);
  const anotarPedido = async estado => {
    try {
      await _db.collection('suscripciones').doc(email).set({
        email,
        origen,
        nombre: nombre || '',
        ip,
        userAgent: sanitizeTexto(req.headers['user-agent'], 300),
        // De donde venia. Hasta el 05/12/2026 esto solo llegaba a Brevo, como
        // texto en el atributo UTM: si algun dia cambia el proveedor de
        // mailing, la atribucion se iba con el. Va el objeto entero (con la
        // landing y la fecha), que es lo que ya se guarda en `compras`.
        utm: utmPedido || null,
        estado,
        pedido: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (error) {
      functions.logger.error('No se pudo anotar la suscripción:', error.message);
    }
  };

  // Sin la llave de Brevo no hay alta posible. El pedido se guarda para no
  // perder a nadie, pero se dice la verdad en vez de contestar que salio
  // bien. Pasa si el formulario se publica antes de configurar Brevo.
  if (!brevo.brevoConfigurado()) {
    functions.logger.error('Alguien quiso suscribirse y BREVO_API_KEY no esta configurada.');
    await encolarContactoBrevo({
      email, nombre, listas: ['suscriptores'], atributos, motivo: 'suscripcion',
      plantilla: plantillaDeAlta(origen),
    });
    await anotarPedido('sin_configurar');
    await decidir('sin_brevo');
    return res.status(503).json({ error: 'no_configurado' });
  }

  // -----------------------------------------------------
  // El carril con confirmacion.
  //
  // Aca cae quien no pudo resolver el captcha por motivos que no dependen de
  // el (una extension que bloquea Cloudflare, el corte del front) y tambien
  // el caso de un secreto mal desplegado. No se le cierra la puerta: se le
  // da el alta, pero con un paso de confirmacion en vez de la bienvenida
  // directa. Un bot no puede completarlo, asi que la lista sigue limpia; una
  // persona hace un clic de mas y no se pierde.
  //
  // La infraestructura ya estaba: pedirDobleOptin quedo en brevo.js cuando
  // se saco el doble opt-in el 2026-11-12, y el trigger ya tiene la rama
  // "if (pedido.doi)". Esto la reconecta para la minoria que la necesita.
  //
  // Dos cosas que NO se hacen aca: ni upsertContacto ni enviarConPlantilla en
  // linea. El alta la hace Brevo cuando la persona confirma; hasta entonces
  // no hay contacto en la lista, que es justamente el punto.
  if (conConfirmacion) {
    // Que plantilla y que vuelta le toca a este origen. El ebook tiene las
    // suyas desde el 25/11/2026, y por eso entra al carril como todo el
    // mundo: antes se lo rechazaba, porque confirmar le habria dado el alta
    // sin entregarle nunca el libro.
    const confirmacion = confirmacionDeAlta(origen);

    // Si falta la plantilla, el carril no tiene barrera y seria un endpoint
    // abierto. Fail-closed a proposito, y es la unica parte de todo esto que
    // cierra en vez de abrir: un carril degradado sin su control no es un
    // carril degradado.
    if (!confirmacion) {
      functions.logger.error('Falta la plantilla de confirmación de este origen: el carril no puede funcionar y se rechaza el alta.', { origen });
      await decidir('rechazado_sin_doi');
      await guardarLoQueDejo('falta_plantilla_doi', 'grave');
      return res.status(400).json({ error: 'captcha_requerido' });
    }

    // El id es el hash de la direccion a proposito: dos envios de la misma
    // persona pisan el mismo documento en vez de encolar dos pedidos, asi no
    // le llegan dos mails de confirmacion. Y de paso el mail no queda escrito
    // en el nombre de un documento.
    await encolarContactoBrevo({
      id: claveDireccion(email),
      email, nombre, listas: ['suscriptores'], atributos,
      motivo: 'suscripcion', doi: true,
      plantilla: confirmacion.plantilla, redirectUrl: confirmacion.volverA,
    });
    await anotarPedido('confirmacion_pendiente');
    await decidir('degradado_doi', { mando: true });
    return res.status(200).json(RESPUESTA_ALTA);
  }

  // El tope diario. Lo que protege no es la lista: es el cupo de 300 mails
  // de Brevo, que comparten las confirmaciones de compra. Pasado el tope el
  // alta no se pierde — se encola sin plantilla y la persona queda suscrita
  // igual — pero no sale un mail mas desde este formulario en todo el dia.
  if ((await mailsDeSuscripcionHoy()) >= TOPE_MAILS_SUSCRIBIR_DIA) {
    functions.logger.error('Tope diario de mails de suscripción alcanzado: el alta se encola sin mail.', {
      tope: TOPE_MAILS_SUSCRIBIR_DIA,
    });
    await encolarContactoBrevo({
      email, nombre, listas: ['suscriptores'], atributos, motivo: 'suscripcion',
    });
    await anotarPedido('tope_diario');
    await decidir('tope_global');
    return res.status(200).json(RESPUESTA_ALTA);
  }

  try {
    // Si ya esta en la lista, no se le manda otro mail de bienvenida: si
    // no, el formulario serviria para molestar a cualquiera cargando su
    // direccion una y otra vez.
    const contacto = await brevo.obtenerContacto(email);
    const idSuscriptores = brevo.idsDeListas(['suscriptores'])[0];
    if (contacto && idSuscriptores && (contacto.listIds || []).includes(idSuscriptores)) {
      // La respuesta es la MISMA que la de un alta nueva, a proposito. Antes
      // contestaba estado 'ya_suscrito', y con eso cualquiera podia averiguar
      // si una direccion ajena estaba en la lista. Queda anotado en el log y
      // en "suscripciones", que es donde hace falta saberlo. El texto que ve
      // la persona no promete un mail nuevo, asi que sirve en los dos casos.
      //
      // Con UNA excepcion: el ebook. Ahi el mail no es un segundo saludo, es
      // la entrega de lo que la persona vino a buscar, porque el enlace al
      // libro esta solo en esa plantilla. Hasta el 2026-11-18 esta rama
      // cortaba antes de mandarlo: quien ya estaba en la lista leia "te lo
      // mandamos a tu casilla" y no le llegaba nada. Para cualquier otro
      // origen la rama sigue sin mandar nada, que es lo que corresponde.
      const ebook = origen === 'ebook' ? await reenviarEbook(email, nombre) : null;
      await anotarPedido(ebook === 'tope' ? 'ebook_tope' : 'ya_suscrito');
      functions.logger.info('Alta de alguien que ya estaba en la lista', { origen, ebook });
      await decidir('ya_suscrito', { mando: ebook === 'reenviado' });
      return res.status(200).json(RESPUESTA_ALTA);
    }

    // Alta directa, sin paso de confirmacion. Lo que cuida que la direccion
    // sea de verdad es el captcha (desde el primer envio), la trampa para
    // bots, el control de tipeos y la revision de MX de mas arriba.
    await brevo.upsertContacto({ email, nombre, listas: ['suscriptores'], atributos });

    // El mail es un agregado: si falla, la persona ya quedo suscrita igual
    // y no tiene sentido devolverle un error por eso.
    // El mail y la constancia son dos cosas independientes: encadenarlas
    // sumaba el viaje a Brevo y el de Firestore uno detras del otro. Ninguna
    // de las dos puede tirar (cada una se traga su error), asi que el
    // Promise.all no necesita catch.
    const mandarBienvenida = (async () => {
      try {
        await brevo.enviarConPlantilla({
          email, nombre,
          templateId: plantillaDeAlta(origen),
          params: { baja: urlDeBaja(email) },
          headers: cabecerasDeBaja(email),
        });
      } catch (error) {
        functions.logger.error('No se pudo mandar el mail del alta:', error.message);
      }
    })();

    await Promise.all([mandarBienvenida, anotarPedido('suscrito')]);
    functions.logger.info('Suscripción nueva', { origen });
    await decidir('suscrito', { mando: true });
    return res.status(200).json(RESPUESTA_ALTA);

  } catch (error) {
    // Brevo no contesto. En vez de perder a quien se quiso suscribir, el
    // alta queda en la cola y el trigger la reintenta.
    functions.logger.error('Brevo no respondió al dar el alta:', error.message);
    // La plantilla viaja con el pedido: el trigger la manda cuando el alta
    // entra de verdad. Sin esto, quien recibe "demorado" queda suscrito pero
    // no recibe nunca el mail — y si venia por el ebook, no recibe el libro.
    await encolarContactoBrevo({
      email, nombre, listas: ['suscriptores'], atributos, motivo: 'suscripcion',
      plantilla: plantillaDeAlta(origen),
    });
    await anotarPedido('reintentando');
    await decidir('demorado', { mando: true });
    return res.status(200).json({ ok: true, estado: 'demorado' });
  }
});

// -------------------------------------------------------
// enviarMailEncolado: el que vacia la cola de mails_salientes. Los
// formularios y los pagos encolan el mail en vez de mandarlo en el momento,
// porque el handshake SMTP con Gmail son dos a seis segundos y en un
// onRequest eso se le cobra a quien esta esperando del otro lado. Ver
// mails.js, que es donde esta la logica.
//
// retry en true: un rato malo de Gmail no pierde el aviso. Que no mande dos
// veces lo cuida mails.js con la marca enviado, porque los triggers de
// Firestore son at-least-once.
// -------------------------------------------------------
exports.enviarMailEncolado = onDocumentCreated({
  document: 'mails_salientes/{id}',
  database: 'cursos',
  region: 'us-central1',
  retry: true,
  maxInstances: 3,
}, async (event) => {
  ensureInit();
  if (!event.data) return;
  await mails.enviarMailEncolado(event.data.ref);
});

// -------------------------------------------------------
// procesarInscripcion: todo lo que el formulario ya no espera.
//
// registrarInscripcion contesta despues de una sola escritura y de ahi en
// adelante trabaja esto: la fila en la planilla, la carta guardada, la
// confirmacion con el PDF, el alta en el mailing y el aviso a Seba.
//
// Son dos triggers porque hay dos colecciones (un formulario con agenda
// escribe su pedido, uno sin agenda escribe en la coleccion suelta), pero la
// logica es una sola y esta en procesarPendiente.
//
// retry en true: un rato malo de Firestore no pierde una inscripcion. Que no
// se procese dos veces lo cuida la marca "pendiente", que se apaga al final.
// -------------------------------------------------------
const OPCIONES_TRIGGER_INSCRIPCION = {
  database: 'cursos',
  region: 'us-central1',
  retry: true,
  maxInstances: 3,
};

exports.procesarInscripcion = onDocumentCreated({
  ...OPCIONES_TRIGGER_INSCRIPCION,
  document: 'inscripciones_pendientes/{id}',
}, (event) => procesarPendiente(event));

// Este tambien se dispara con los pedidos que crea iniciarAgenda (los de la
// agenda suelta, origen 'directo'): procesarPendiente los deja pasar porque
// no tienen la marca.
exports.procesarPedidoDeAgenda = onDocumentCreated({
  ...OPCIONES_TRIGGER_INSCRIPCION,
  document: 'agenda_pedidos/{id}',
}, (event) => procesarPendiente(event));

async function procesarPendiente(event) {
  ensureInit();
  if (!event.data) return;
  const ref = event.data.ref;

  // event.data es la foto del momento de la creacion. Con retry en true esto
  // puede correr dos veces, asi que se vuelve a leer: los triggers de
  // Firestore son at-least-once y mandar la confirmacion dos veces se nota.
  const snap = await ref.get();
  if (!snap.exists) return;
  const d = snap.data();

  // Un pedido de la agenda suelta, o algo que ya se proceso.
  if (!d.pendiente) return;

  const config = FORMULARIOS_INSCRIPCION[d.formId];
  if (!config) {
    // Un formulario que ya no existe: no hay reintento que lo arregle.
    functions.logger.error('Inscripcion pendiente de un formulario desconocido', { formId: d.formId });
    await ref.update({ pendiente: false, error: 'formulario_desconocido' });
    return;
  }

  const valores = d.valores || {};
  const tieneMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valores.email || '');
  // Solo los formularios con agenda guardan su pedido en agenda_pedidos: ese
  // id es el que necesita la fila para despues decir donde quedo.
  const pedidoId = config.agenda ? ref.id : null;

  // Todo lo que se encola abajo lleva un nombre derivado del id de esta
  // inscripcion, y no uno al azar. Es lo que hace que este trigger sea
  // repetible: si el update del final falla, el reintento reescribe los
  // mismos cuatro documentos en lugar de pedir una segunda fila en la
  // planilla y un segundo aviso. Los cuatro los consume un
  // onDocumentCreated, asi que reescribirlos no dispara nada.

  // Las cuatro cosas son independientes entre si y cada una se traga su
  // error: que falle una no puede dejar las otras sin hacer. Lo unico que no
  // se traga nada es el update final, que es el que marca esto como hecho.
  const guardarCartaYAvisar = (async () => {
    let cartaGuardada = false;
    if (d.carta) {
      try {
        await guardarCartaInscripcion(config, d.carta);
        cartaGuardada = true;
      } catch (error) {
        functions.logger.error('No se pudo guardar la carta de la inscripción:', error.message);
      }
    }

    const filasHtml = [...config.campos, ...(config.camposFinales || [])].map(c =>
      `<tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;width:180px;">${escapeHtml(c.label)}</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(valores[c.key] || '—')}</td></tr>`
    ).join('') + (config.carta
      ? `<tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;width:180px;">Carta</td><td style="padding:10px;border-bottom:1px solid #eee;">${cartaGuardada
        ? `Guardada en tus cartas de <a href="https://sebabru.com/cartas/">sebabru.com/cartas</a> (${escapeHtml(config.carta.grupo)})`
        : 'No se guardó: el lugar no se eligió de la lista. Cargala a mano.'}</td></tr>`
      : '');

    await mails.encolarMail(_db, {
      id: `inscripcion-${ref.id}`,
      para: AVISOS_INSCRIPCION,
      asunto: config.asuntoAviso
        ? config.asuntoAviso(valores)
        : `📝 Nueva inscripción — ${config.nombreEvento}`,
      motivo: `inscripcion:${d.formId}`,
      html: `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;">
          <h2 style="color:#249b95;">Nueva inscripción: ${escapeHtml(config.nombreEvento)}</h2>
          <table style="width:100%;border-collapse:collapse;margin-top:16px;">
            ${filasHtml}
          </table>
        </div>
      `,
    });
  })();

  // La confirmacion (con la carta en PDF) la manda enviarCartaInscripcion,
  // aparte: armar el PDF tarda y pesa 2 GiB de memoria.
  const pedirConfirmacion = (async () => {
    if (!config.confirmacion || !tieneMail) return;
    try {
      await _db.collection('envios_carta').doc(ref.id).set({
        formId: d.formId,
        email: valores.email,
        nombre: valores.nombre || '',
        modalidad: valores.modalidad || null,
        carta: d.carta || null,
        urlAgenda: d.urlAgenda || null,
        creado: new Date().toISOString(),
      });
    } catch (error) {
      functions.logger.error('No se pudo pedir el mail de confirmación:', error.message);
    }
  })();

  // El alta en el mailing. A la lista del formulario entra siempre; a la de
  // lunaciones, solo si marco el casillero.
  const altaEnElMailing = (async () => {
    if (!tieneMail) return;
    const quiereNovedades = valores.novedades === 'Sí';
    await encolarContactoBrevo({
      id: `inscripcion-${ref.id}`,
      email: valores.email,
      nombre: valores.nombre || '',
      listas: [
        ...(config.brevoLista ? [config.brevoLista] : []),
        ...(quiereNovedades ? ['suscriptores'] : []),
      ],
      atributos: {
        ORIGEN: `formulario-${d.formId}`,
        CONSENTIMIENTO: quiereNovedades ? 'formulario-checkbox' : 'relacion-comercial',
        TELEFONO_TXT: valores.telefono || '',
      },
      motivo: `inscripcion:${d.formId}`,
    });
  })();

  await Promise.all([
    encolarFilaPlanilla({
      id: `inscripcion-${ref.id}`,
      tipo: 'inscripcion', formId: d.formId, pedidoId,
      valores, estadoCarta: d.estadoCarta || '', ahora: d.ahora || '',
    }),
    guardarCartaYAvisar,
    pedirConfirmacion,
    altaEnElMailing,
    // El padron de la escuela. Solo los formularios que lo declaran (las
    // formaciones): consultas y el libro siguen igual que siempre.
    (async () => {
      if (!config.padron) return;
      await encolarPadron({
        id: `inscripcion-${ref.id}`,
        cursoId: config.padron.cursoId,
        formId: d.formId,
        inscripcionId: ref.id,
        valores,
        ahora: d.ahora || '',
      });
    })(),
  ]);

  // Recien ahora se apaga la marca: si algo de arriba tira, el reintento
  // vuelve a entrar en vez de dar la inscripcion por procesada. Y se borra la
  // carga cruda, que ya no hace falta y son los datos de nacimiento de una
  // persona guardados dos veces.
  await ref.update({
    pendiente: false,
    procesado: new Date().toISOString(),
    valores: admin.firestore.FieldValue.delete(),
    carta: admin.firestore.FieldValue.delete(),
  });
  functions.logger.info('Inscripción procesada', { formId: d.formId, id: ref.id });
}

// -------------------------------------------------------
// escribirFilaPlanilla: el que vacia la cola de filas_planilla. La API de
// Sheets son dos a cinco segundos y nada de lo que escribe lo mira quien
// esta esperando del otro lado: la fila la lee Seba.
//
// retry en true: un rato malo de Sheets no pierde la fila. Y hace falta por
// otra razon, que esta explicada en escribirSesionDeLaCola: cuando el turno
// llega antes que la fila del formulario, el reintento es el que espera.
// -------------------------------------------------------
exports.escribirFilaPlanilla = onDocumentCreated({
  document: 'filas_planilla/{id}',
  database: 'cursos',
  region: 'us-central1',
  retry: true,
  maxInstances: 3,
}, async (event) => {
  ensureInit();
  if (!event.data) return;
  const ref = event.data.ref;

  // event.data es la foto del momento en que se creo el documento. Con
  // retry en true esto puede correr dos veces, asi que se vuelve a leer para
  // ver la marca de "ya escrito": los triggers de Firestore son
  // at-least-once y una fila duplicada en la planilla no se nota.
  const snap = await ref.get();
  if (!snap.exists) return;
  const trabajo = snap.data();
  if (trabajo.escrito) {
    functions.logger.info('La fila ya estaba escrita, no se repite', { id: ref.id });
    return;
  }

  if (trabajo.tipo === 'sesion') await escribirSesionDeLaCola(trabajo);
  else await escribirInscripcionDeLaCola(trabajo);

  await ref.update({ escrito: new Date().toISOString() });
});

// -------------------------------------------------------
// escribirFilaPadron: el que vacia la cola padron_pendientes y arma la fila
// durable de cada inscripcion.
//
// retry en true y se vuelve a leer el documento antes de trabajar: los
// triggers son at-least-once. La idempotencia real la da el id derivado de
// la fila ({cursoId}__{mail}), asi que entrar dos veces reescribe la misma.
// -------------------------------------------------------
exports.escribirFilaPadron = onDocumentCreated({
  document: 'padron_pendientes/{id}',
  database: 'cursos',
  region: 'us-central1',
  retry: true,
  maxInstances: 3,
}, async (event) => {
  ensureInit();
  if (!event.data) return;
  const ref = event.data.ref;
  const snap = await ref.get();
  if (!snap.exists) return;
  const trabajo = snap.data();
  if (trabajo.escrito) {
    functions.logger.info('La fila del padrón ya estaba escrita, no se repite', { id: ref.id });
    return;
  }

  const cursoId = String(trabajo.cursoId || '').trim();
  if (!cursoId) {
    // Sin curso no hay fila posible, y no hay reintento que lo arregle: se
    // custodia para que el dato no se pierda y alguien lo cargue a mano.
    functions.logger.error('Fila de padrón sin curso', { id: ref.id });
    await custodiar({
      endpoint: 'padron',
      motivo: 'fila_sin_curso',
      gravedad: 'grave',
      datos: trabajo.valores || {},
      contacto: { email: (trabajo.valores || {}).email, nombre: (trabajo.valores || {}).nombre },
    });
    await ref.update({ escrito: new Date().toISOString(), error: 'fila_sin_curso' });
    return;
  }

  const config = FORMULARIOS_INSCRIPCION[trabajo.formId] || { campos: [] };
  const valores = trabajo.valores || {};
  const emailNorm = mailNormalizado(valores.email);
  const clave = claveDePadron(cursoId, emailNorm, valores.nombre);
  const filaRef = _db.collection('padron').doc(clave);

  await asegurarColumnasDePadron(cursoId, trabajo.formId, config);

  // Solo las columnas que trae el formulario. Van como objeto anidado y no
  // con rutas punteadas porque set() no interpreta las rutas: con
  // merge:true el mapa se mergea igual, asi que lo que Seba cargo a mano en
  // otra columna no se toca.
  const campos = {};
  for (const col of columnasDeFormulario(config)) {
    if (valores[col.key] === undefined) continue;
    campos[col.key] = valores[col.key];
  }

  const yaEstaba = (await filaRef.get()).exists;
  const payload = {
    cursoId,
    email: valores.email || '',
    emailNorm,
    nombre: valores.nombre || '',
    nombreNorm: nombreNormalizado(valores.nombre),
    telefono: valores.telefono || '',
    nacimiento: {
      fecha: valores.fechaNacimiento || '',
      hora: valores.horaNacimiento || '',
      lugar: valores.lugarNacimiento || '',
    },
    formId: trabajo.formId || '',
    inscripcionId: trabajo.inscripcionId || '',
    alta: trabajo.ahora || '',
    campos,
    actualizado: admin.firestore.FieldValue.serverTimestamp(),
    actualizadoPor: 'formulario',
  };
  // Una reinscripcion actualiza el contacto y nada mas: la plata, el estado
  // y el acceso al aula son de quien los cargo, no del formulario.
  if (!yaEstaba) {
    Object.assign(payload, {
      origen: 'formulario',
      estado: 'activo',
      pagos: [],
      // Nace con el plan del curso: el tipo que eligio y el mes de inicio de
      // clases, que es lo que hace que los vencimientos existan.
      plan: await planInicialDePadron(cursoId, valores.formaPago),
      pagado: 0,
      aulaDada: false,
      creado: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await filaRef.set(payload, { merge: true });

  await ref.update({ escrito: new Date().toISOString() });
  functions.logger.info('Fila de padrón escrita', { cursoId, nueva: !yaEstaba });
});

// Las columnas de un curso, la primera vez que entra alguien.
//
// Si el documento YA existe, no se reescribe: solo se agregan al final las
// columnas del formulario que falten. Es la misma idea que
// `columnasPorEncabezado: true` en la planilla, y por la misma razon: desde la
// etapa 2 Seba configura sus propias columnas aca (el orden, las ocultas, las
// que agrega a mano desde el panel) y pisar eso seria perder su trabajo.
//
// Antes cortaba y se iba si el documento existia. Eso dejaba un bug callado:
// un campo nuevo en la config aparecia en `campos[key]` de cada fila -- el
// dato se guardaba -- pero el panel no lo mostraba nunca, porque la columna no
// existia. Paso la primera vez con el codigo de descuento.
//
// Va en transaccion porque dos inscripciones a la vez leerian las mismas
// columnas y la segunda escritura se comeria lo que agrego la primera.
async function asegurarColumnasDePadron(cursoId, formId, config) {
  try {
    const ref = _db.collection('padron_columnas').doc(cursoId);
    const delFormulario = columnasDeFormulario(config);
    await _db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      const semilla = cursadaDeFormacion(cursoId);
      if (!doc.exists) {
        tx.set(ref, {
          cursoId,
          formId: formId || '',
          nombreCurso: config.nombreEvento || cursoId,
          hojaPlanilla: config.hoja || '',
          columnas: delFormulario,
          meses: [],
          cursada: semilla.cursada,
          plan: semilla.plan,
          creado: admin.firestore.FieldValue.serverTimestamp(),
        });
        return;
      }
      const v = doc.data();
      const cambios = {};

      const columnas = v.columnas || [];
      const faltan = delFormulario.filter(c => !columnas.some(x => x.key === c.key));
      if (faltan.length) {
        let orden = columnas.reduce((max, c) => Math.max(max, Number(c.orden) || 0), 0);
        cambios.columnas = columnas.concat(faltan.map(c => ({ ...c, orden: ++orden })));
        functions.logger.info('Columnas nuevas en el padrón', {
          cursoId, agregadas: faltan.map(c => c.key),
        });
      }

      // Lo mismo que con las columnas: se completa lo que falte y no se pisa
      // nada. Un documento creado antes de que existiera la cursada no tiene
      // esos campos, y el inicio de clases cargado a mano desde el panel gana
      // siempre sobre la semilla del codigo.
      const cursada = { dia: '', horario: '', inicio: '', ...(v.cursada || {}) };
      const plan = { tipo: '', cuotas: null, desde: '', total: null, ...(v.plan || {}) };
      let faltaba = false;
      for (const k of ['dia', 'horario', 'inicio']) {
        if (!cursada[k] && semilla.cursada[k]) { cursada[k] = semilla.cursada[k]; faltaba = true; }
      }
      for (const k of ['tipo', 'cuotas', 'desde']) {
        if (!plan[k] && semilla.plan[k]) { plan[k] = semilla.plan[k]; faltaba = true; }
      }
      if (faltaba) { cambios.cursada = cursada; cambios.plan = plan; }

      if (Object.keys(cambios).length) tx.update(ref, cambios);
    });
  } catch (error) {
    // Que falte la config de columnas no puede impedir que la fila se
    // guarde: el panel sabe pintar una fila sin columnas declaradas.
    functions.logger.error('No se pudieron crear las columnas del padrón:', error.message);
  }
}

// La fila de un formulario. Es lo que hacia registrarInscripcion antes de
// contestar.
async function escribirInscripcionDeLaCola(trabajo) {
  const config = FORMULARIOS_INSCRIPCION[trabajo.formId];
  if (!config) {
    // Un formulario que ya no existe: no hay reintento que lo arregle.
    functions.logger.error('Fila encolada de un formulario desconocido', { formId: trabajo.formId });
    return;
  }
  const spreadsheetId = planillaDeFormulario(config);
  if (!spreadsheetId) throw new Error(`Falta la planilla del formulario ${trabajo.formId}`);

  const sheets = getSheetsClient();
  const titulos = await asegurarHojaInscripcion(
    sheets, spreadsheetId, config.hoja, encabezadosDeFormulario(config), config.columnasPorEncabezado
  );
  const fila = filaDeFormulario(
    config, titulos, trabajo.valores || {}, trabajo.estadoCarta || '', trabajo.ahora || '', trabajo.pedidoId
  );

  // El rango es la columna A, no A1: con A1, Sheets estira la "tabla" a
  // todas las columnas pegadas y, si alguna arrastra formato o una formula
  // hasta el fondo de la hoja, la fila nueva termina mil filas mas abajo,
  // lejos de los datos. Mirando solo la columna A (la fecha, que siempre
  // escribimos nosotros) cae siempre despues del ultimo pedido.
  const escrito = await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${config.hoja}!A:A`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [fila] },
  });
  const rango = escrito.data?.updates?.updatedRange || null;

  // En que planilla y en que celdas quedo, para no tener que adivinar cuando
  // alguien no encuentra una fila.
  functions.logger.info('Fila agregada', {
    formId: trabajo.formId,
    planilla: spreadsheetId,
    rango: rango || '(no lo dijo)',
    columnas: titulos.length,
  });

  // Y se le avisa al pedido donde quedo su fila, que es lo que despues
  // permite escribir el dia y la hora del turno en esa misma fila en vez de
  // en una nueva.
  if (trabajo.pedidoId && rango) {
    await _db.collection('agenda_pedidos').doc(trabajo.pedidoId).set({ filaPlanilla: rango }, { merge: true });
  }
}

// El dia y la hora de un turno.
async function escribirSesionDeLaCola(trabajo) {
  const snap = await _db.collection('agenda_pedidos').doc(trabajo.pedidoId).get();
  if (!snap.exists) {
    functions.logger.error('Sesion encolada de un pedido que no existe', { pedidoId: trabajo.pedidoId });
    return;
  }
  const pedido = snap.data();

  // Aca esta la carrera que trajo encolar las dos cosas: si alguien llena el
  // formulario y elige el horario enseguida, el turno puede llegar antes que
  // la fila. Entonces no se agrega una fila nueva (seria la segunda de la
  // misma persona, y nadie se enteraria): se tira, y el reintento del
  // trigger vuelve en unos segundos, cuando la fila ya este.
  if (pedido.origen !== 'directo' && !pedido.filaPlanilla) {
    throw new Error('la fila del formulario todavia no esta en la planilla: se reintenta');
  }

  const filaNueva = await escribirSesionEnPlanilla(pedido, trabajo.inicioMs, trabajo.pedidoId);
  if (filaNueva) {
    await snap.ref.set({ filaPlanilla: filaNueva }, { merge: true });
  }
}

// -------------------------------------------------------
// sincronizarContactoBrevo: el que vacia la cola de brevo_contactos. Cada
// compra y cada inscripcion deja ahi un pedido en vez de llamar a Brevo en
// el momento, asi un problema del mailing no puede demorar ni romper un
// cobro.
//
// retry en true: si Brevo esta caido, Cloud Functions reintenta solo. Pero
// un error permanente (una direccion que Brevo rechaza) no se reintenta al
// infinito: se anota en el documento y queda ahi para mirarlo.
// -------------------------------------------------------

const { onDocumentWritten } = require('firebase-functions/v2/firestore');

exports.sincronizarContactoBrevo = onDocumentCreated({
  document: 'brevo_contactos/{id}',
  database: 'cursos',
  region: 'us-central1',
  retry: true,
  maxInstances: 3,
}, async (event) => {
  ensureInit();
  const pedido = event.data?.data();
  if (!pedido || !EMAIL_VALIDO.test(pedido.email || '')) return;

  // Sin llave no hay nada que hacer, y reintentarlo no la va a traer.
  if (!brevo.brevoConfigurado()) {
    functions.logger.warn('Pedido de mailing sin BREVO_API_KEY: queda en la cola.', { id: event.params.id });
    return;
  }

  try {
    if (pedido.doi) {
      // pedido.plantilla significa lo mismo en las dos ramas: la plantilla de
      // ESTE pedido. Aca es la del doble opt-in (la general, o la del ebook
      // que confirma y lleva al libro); abajo es el transaccional que sale
      // despues del alta. Que esta rama la ignorara es exactamente el bug que
      // dejo al ebook afuera del carril hasta el 25/11/2026: si se vuelve a
      // sacar de aca, el regalo deja de llegar otra vez.
      await brevo.pedirDobleOptin({
        email: pedido.email,
        nombre: pedido.nombre,
        atributos: pedido.atributos,
        listas: pedido.listas,
        redirectUrl: pedido.redirectUrl,
        plantilla: pedido.plantilla,
      });
    } else {
      await brevo.upsertContacto({
        email: pedido.email,
        nombre: pedido.nombre,
        listas: pedido.listas,
        atributos: pedido.atributos,
        quitarDeListas: pedido.quitarDeListas,
      });

      // El alta que no se pudo hacer en linea tambien tiene que mandar su
      // mail: es lo que "demorado" le prometio a la persona, y si venia por
      // el ebook es el libro entero. El params.baja no es opcional —
      // {{ unsubscribe }} no se sustituye en un transaccional, asi que sin
      // el param el enlace de baja de la plantilla queda vacio.
      //
      // Si el envio falla, cae en el catch de abajo con el mismo criterio
      // que el upsert. Un reintento puede duplicar el mail, porque el
      // upsert es idempotente pero el envio no: para la entrega del libro un
      // mail de mas es mejor que ninguno.
      if (pedido.plantilla) {
        await brevo.enviarConPlantilla({
          email: pedido.email,
          nombre: pedido.nombre,
          templateId: pedido.plantilla,
          params: { baja: urlDeBaja(pedido.email) },
          headers: cabecerasDeBaja(pedido.email),
        });
      }
    }
    // Listo: la cola no tiene por que crecer.
    await event.data.ref.delete();
  } catch (error) {
    const permanente = error instanceof brevo.BrevoError
      && error.status >= 400 && error.status < 500 && error.status !== 429;

    if (permanente) {
      functions.logger.error('Brevo rechazó el contacto, no se reintenta:', { message: error.message, code: error.code });
      await event.data.ref.update({
        error: String(error.message).slice(0, 500),
        fallo: admin.firestore.FieldValue.serverTimestamp(),
      });

      // Y ademas se custodia, que es lo que faltaba. El documento con el
      // error se quedaba en la cola y el unico que lo nombraba era el
      // resumen de la manana siguiente: ni mail en el momento, ni aparicion
      // en el panel. Asi estuvo roto el carril con confirmacion del 21 al
      // 25/11/2026 y cuatro personas esperaron tres dias.
      //
      // No tira nunca y no lleva req, asi que no le corre el tope por IP:
      // esto no lo origina una conexion, lo origina un fallo nuestro.
      await custodiar({
        endpoint: 'sincronizarContactoBrevo',
        motivo: `brevo_rechazo_${error.code || error.status || 'desconocido'}`,
        datos: {
          email: pedido.email, nombre: pedido.nombre, listas: pedido.listas,
          atributos: pedido.atributos, doi: pedido.doi || false,
          plantilla: pedido.plantilla || null, motivoDelPedido: pedido.motivo || null,
          error: String(error.message).slice(0, 500),
        },
        contacto: { email: pedido.email, nombre: pedido.nombre },
      });
      return;
    }
    // Transitorio: que lo reintente Cloud Functions.
    throw error;
  }
});

// -------------------------------------------------------
// La baja de la lista de correo.
//
// POR QUE HAY QUE HACERLA NOSOTROS
//
// El tag {{ unsubscribe }} de Brevo es de CAMPANAS. Los mails de
// bienvenida y del ebook no salen como campana: salen como transaccional
// por /smtp/email con templateId, y en ese canal Brevo no sustituye el
// tag — el href queda vacio y el enlace no existe. Lo comprobamos el
// 2026-11-13 con el tag puesto dos veces en cada plantilla.
//
// Lo que SI funciona en un transaccional son los params, asi que la URL
// se calcula aca y viaja como {{ params.baja }}.
//
// El token es un HMAC del mail: sin el, la URL seria adivinable y
// cualquiera podria dar de baja a cualquiera cambiando la direccion.
// -------------------------------------------------------
function tokenDeBaja(email) {
  const secreto = process.env.BAJA_SECRET;
  // Sin secreto no se firma: un HMAC con clave vacia lo calcula cualquiera,
  // asi que seria peor que no tener token.
  if (!secreto) return null;
  return crypto.createHmac('sha256', secreto)
    .update(String(email).trim().toLowerCase())
    .digest('hex')
    .slice(0, 24);
}

function urlDeBaja(email) {
  const token = tokenDeBaja(email);
  // Sin secreto configurado, la salida es la pagina de privacidad, que
  // explica como pedir la baja por mail. Nunca un enlace que no funciona.
  if (!token) return `${process.env.SITE_URL || 'https://sebabru.com'}/privacidad/`;
  const e = encodeURIComponent(String(email).trim().toLowerCase());
  return `${process.env.SITE_URL || 'https://sebabru.com'}/baja/?e=${e}&t=${token}`;
}

// Las cabeceras estandar de baja (RFC 8058). Con esto Gmail muestra su
// propio boton "Cancelar suscripcion" al lado del remitente, que es donde
// mucha gente lo busca antes de leer el pie. Si no hay secreto, no se
// mandan: una cabecera de un clic que apunta a /privacidad no cumple nada.
function cabecerasDeBaja(email) {
  if (!tokenDeBaja(email)) return undefined;
  return {
    'List-Unsubscribe': `<${urlDeBaja(email)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

// -------------------------------------------------------
// altaEnNovedades: el alta en la lista de correo cuando alguien marca un
// casillero del sitio (el modal de la escuela o la calculadora).
//
// Manda la bienvenida, que no es un lujo: es el primer aviso de que quedo
// en la lista. Sin ella, la primera campana le llega a alguien que no se
// acuerda de haberse anotado, y eso se denuncia como spam.
// -------------------------------------------------------
async function altaEnNovedades({ email, nombre, origen, consentimiento }) {
  // Si el contacto ya existia, no le pisamos el origen: el de la compra o
  // del formulario dice mas que "escuela".
  const existente = await brevo.obtenerContacto(email);

  await brevo.upsertContacto({
    email,
    nombre: nombre || '',
    listas: ['suscriptores'],
    atributos: existente ? {} : {
      ORIGEN: origen,
      CONSENTIMIENTO: consentimiento,
      FECHA_ALTA: brevo.fechaBrevo(new Date()),
    },
  });

  // La bienvenida es un agregado: la persona ya quedo en la lista, asi que
  // no tiene sentido que el trigger reintente el alta entera por esto.
  try {
    await brevo.enviarConPlantilla({
      email,
      nombre: nombre || '',
      templateId: process.env.BREVO_BIENVENIDA_TEMPLATE_ID,
      params: { baja: urlDeBaja(email) },
      headers: cabecerasDeBaja(email),
    });
  } catch (error) {
    functions.logger.error('No se pudo mandar la bienvenida:', error.message);
  }
}

// -------------------------------------------------------
// sincronizarAlumnoBrevo: mantiene al dia la lista de alumnos y la de
// interesados. Mira "usuarios/{email}", que es por donde pasan todos los
// accesos (los pagos, las invitaciones, los regalos, los enlaces y la
// carga a mano del panel), asi que con este trigger no hay que tocar
// ninguna ruta de cobro.
//
// Nunca escribe en "usuarios": si lo hiciera, se dispararia a si mismo.
// -------------------------------------------------------
exports.sincronizarAlumnoBrevo = onDocumentWritten({
  document: 'usuarios/{email}',
  database: 'cursos',
  region: 'us-central1',
  maxInstances: 3,
}, async (event) => {
  if (!brevo.brevoConfigurado()) return;

  const antes = event.data?.before?.data() || {};
  const despues = event.data?.after?.data();
  if (!despues) return; // se borro el usuario: el contacto no se toca

  const email = String(event.params.email || '').toLowerCase();
  if (!EMAIL_VALIDO.test(email)) return;

  // El casillero "quiero recibir contenido astrologico" del modal de
  // ingreso. Se mira aparte de los cursos porque quien recien se registro
  // todavia no tiene ninguno y, sin embargo, ya dijo que si.
  //
  // Igual que en la calculadora, reacciona SOLO al cambio del casillero: si
  // la persona se dio de baja desde un mail y el documento sigue diciendo
  // true, cualquier otra escritura la volveria a suscribir.
  const queriaNovedades = antes.novedades === true;
  const quiereNovedades = despues.novedades === true;
  if (queriaNovedades !== quiereNovedades) {
    if (quiereNovedades) {
      await altaEnNovedades({
        email,
        nombre: despues.nombre || '',
        origen: 'escuela',
        consentimiento: 'escuela-novedades',
      });
    } else {
      await brevo.quitarDeLista(email, ['suscriptores']);
    }
  }

  const cursos = Array.isArray(despues.cursos) ? despues.cursos : [];
  const interesados = Array.isArray(despues.interesados) ? despues.interesados : [];

  // El documento tambien se escribe cuando alguien cambia solo su nombre:
  // ahi no hay nada que sincronizar.
  const igual = cursosComoTexto(antes.cursos) === cursosComoTexto(cursos)
    && cursosComoTexto(antes.interesados) === cursosComoTexto(interesados);
  if (igual) return;

  // Recien registrado, sin cursos ni intereses todavia: no es ni alumno ni
  // interesado, no va a ninguna lista.
  if (!cursos.length && !interesados.length) return;

  const esAlumno = cursos.length > 0;

  // Si el contacto es nuevo le ponemos origen y consentimiento; si ya
  // existe no se los pisamos, porque los de la compra o del formulario
  // dicen mas que "escuela".
  const existente = await brevo.obtenerContacto(email);
  const atributosNuevos = existente ? {} : {
    ORIGEN: 'escuela',
    CONSENTIMIENTO: 'relacion-comercial',
    FECHA_ALTA: brevo.fechaBrevo(new Date()),
  };

  await brevo.upsertContacto({
    email,
    nombre: despues.nombre || '',
    listas: [esAlumno ? 'alumnos' : 'interesados'],
    // Quien compro deja de ser un interesado: no tiene sentido que le siga
    // llegando el aviso de "mirá la clase gratis" de un curso que ya tiene.
    quitarDeListas: esAlumno ? ['interesados'] : [],
    atributos: { CURSOS: cursosComoTexto(cursos), ...atributosNuevos },
  });
});

// -------------------------------------------------------
// aulaAlPadron: dar el aula de una formacion anota a la persona en la
// planilla de esa formacion.
//
// Antes eran dos gestos separados: tildar el curso en "Editar usuario" daba
// el acceso, y si esa persona no habia entrado por el formulario no quedaba
// en ningun padron. El panel decia que la formacion tenia dos anotados
// mientras el aula tenia cuatro.
//
// Va en un trigger y no en el boton del panel a proposito: `usuarios.cursos`
// se escribe desde tres lugares (el casillero del panel, el boton "Dar
// acceso" del padron y la herramienta de migrar acceso) y asi el padron se
// completa por los tres. Reacciona solo a los cursos que se AGREGARON, y
// solo a los de `FORMACIONES_ESCUELA`: un curso grabado no tiene padron.
// -------------------------------------------------------
exports.aulaAlPadron = onDocumentWritten({
  document: 'usuarios/{email}',
  database: 'cursos',
  region: 'us-central1',
  maxInstances: 3,
}, async (event) => {
  ensureInit();
  const antes = event.data?.before?.data() || {};
  const despues = event.data?.after?.data();
  if (!despues) return; // se borro el usuario: el padron no se toca

  const emailNorm = mailNormalizado(event.params.email);
  if (!EMAIL_VALIDO.test(emailNorm)) return;

  const tenia = new Set(Array.isArray(antes.cursos) ? antes.cursos : []);
  const ahora = Array.isArray(despues.cursos) ? despues.cursos : [];
  const conPadron = new Set(FORMACIONES_ESCUELA.map(f => f.cursoId));
  const nuevos = ahora.filter(c => conPadron.has(c) && !tenia.has(c));
  if (!nuevos.length) return;

  const nombre = sanitizeTexto(despues.nombre, 200);
  for (const cursoId of nuevos) {
    try {
      const clave = claveDePadron(cursoId, emailNorm, nombre);
      const filaRef = _db.collection('padron').doc(clave);
      if ((await filaRef.get()).exists) continue;

      // La segunda red: una fila importada o cargada a mano puede existir con
      // otra clave (sin mail, por ejemplo) y tener el mail puesto despues.
      const mismo = await _db.collection('padron')
        .where('cursoId', '==', cursoId).where('emailNorm', '==', emailNorm).limit(1).get();
      if (!mismo.empty) continue;

      await filaRef.set({
        cursoId,
        email: emailNorm, emailNorm,
        nombre, nombreNorm: nombreNormalizado(nombre),
        telefono: '',
        nacimiento: { fecha: '', hora: '', lugar: '' },
        origen: 'aula',
        formId: '', inscripcionId: '',
        alta: new Date().toISOString(),
        estado: 'activo',
        campos: {},
        pagos: [], plan: await planInicialDePadron(cursoId, ''), pagado: 0,
        // El aula es justamente lo que disparo esta fila.
        aulaDada: true,
        aulaDadaEn: admin.firestore.FieldValue.serverTimestamp(),
        creado: admin.firestore.FieldValue.serverTimestamp(),
        actualizado: admin.firestore.FieldValue.serverTimestamp(),
        actualizadoPor: 'aulaAlPadron',
      });
      await anotarMovimientoDePadron(clave, 'altaPorAula', null, { cursoId, email: emailNorm }, 'aulaAlPadron');
      functions.logger.info('Alta en el padrón por acceso al aula', { cursoId });
    } catch (error) {
      // Si falla, la persona tiene el aula y no esta en la planilla: es
      // exactamente el tipo de hueco callado que la custodia existe para
      // evitar. No se tira: los demas cursos de la misma escritura siguen.
      functions.logger.error('No se pudo anotar en el padrón por el aula:', error.message);
      await custodiar({
        endpoint: 'aulaAlPadron',
        motivo: 'alta_padron_por_aula',
        gravedad: 'normal',
        datos: { cursoId, error: error.message },
        contacto: { email: emailNorm, nombre },
      });
    }
  }
});

// -------------------------------------------------------
// sincronizarNovedadesTucarta: el casillero "quiero recibir novedades" de
// la calculadora de cartas, que hasta ahora se leia copiando mails a mano
// desde el panel.
//
// Reacciona SOLO al cambio del casillero, no a cualquier escritura del
// documento. Es importante: si alguien se da de baja desde un mail y el
// documento sigue diciendo novedades:true, un trigger menos cuidadoso lo
// volveria a suscribir en la proxima carta que guarde.
// -------------------------------------------------------
exports.sincronizarNovedadesTucarta = onDocumentWritten({
  document: 'tucarta_usuarios/{uid}',
  database: 'cursos',
  region: 'us-central1',
  maxInstances: 3,
}, async (event) => {
  if (!brevo.brevoConfigurado()) return;

  const antes = event.data?.before?.data() || {};
  const despues = event.data?.after?.data() || {};

  const email = String(despues.email || antes.email || '').toLowerCase();
  if (!EMAIL_VALIDO.test(email)) return;

  const queria = antes.novedades === true;
  const quiere = despues.novedades === true;
  if (queria === quiere) return;

  if (quiere) {
    await altaEnNovedades({
      email,
      nombre: despues.nombre || '',
      origen: 'tucarta',
      consentimiento: 'tucarta-novedades',
    });
  } else {
    await brevo.quitarDeLista(email, ['suscriptores']);
  }
});

// -------------------------------------------------------
// descargarCertificado: entrega el certificado de egreso
//
// Los PDF estaban en public/escuela/certificados/pdfs/ y se bajaban desde una
// URL publica y adivinable (el archivo se llama como la persona). Cada
// certificado lleva el DNI impreso, asi que eso era un dato personal al aire.
// Ahora viven en functions/certificados/, que no se publica, y salen solo por
// aca: con sesion iniciada y unicamente el propio.
//
// Quien tiene derecho a cual archivo se define en la coleccion "certificados"
// de Firestore, un documento por egresadx con el mail como id:
//   certificados/alguien@ejemplo.com -> { archivo, nombre, curso }
// La coleccion esta cerrada a los clientes en firestore.rules: la escribe solo
// el Admin SDK (las herramientas de admin), nunca el navegador.
// -------------------------------------------------------
const CERTIFICADOS_DIR = require('path').join(__dirname, 'certificados');
const NOMBRE_PDF_VALIDO = /^[a-zA-Z0-9._-]+\.pdf$/;

exports.descargarCertificado = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Debés iniciar sesión para descargar tu certificado.' });
  }

  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  if (!(await checkRateLimit('descargarCertificado', req, 20))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const userEmail = (decodedToken.email || '').toLowerCase().trim();
  if (!userEmail) return res.status(403).json({ error: 'Tu cuenta no tiene un mail asociado.' });

  try {
    const snap = await _db.collection('certificados').doc(userEmail).get();
    if (!snap.exists) {
      // Mismo mensaje para "no sos egresadx" y "todavia no cargamos el tuyo":
      // no hace falta que esta respuesta diga quien tiene certificado y quien no.
      return res.status(404).json({ error: 'No encontramos un certificado a tu nombre. Si creés que es un error, escribinos a info@sebabru.com.' });
    }

    const archivo = String(snap.data().archivo || '');
    // El nombre del archivo viene de Firestore, que escribe solo el Admin SDK,
    // pero igual se valida: alcanza un "../" para salirse de la carpeta.
    if (!NOMBRE_PDF_VALIDO.test(archivo)) {
      functions.logger.error('Certificado con nombre de archivo invalido', { userEmail, archivo });
      return res.status(500).json({ error: 'No pudimos preparar tu certificado. Escribinos a info@sebabru.com.' });
    }

    const ruta = require('path').join(CERTIFICADOS_DIR, archivo);
    if (!ruta.startsWith(CERTIFICADOS_DIR)) {
      functions.logger.error('Intento de salir de la carpeta de certificados', { userEmail, archivo });
      return res.status(400).json({ error: 'Pedido inválido.' });
    }

    let pdf;
    try {
      pdf = await require('fs').promises.readFile(ruta);
    } catch (e) {
      functions.logger.error('Falta el PDF del certificado en el deploy', { userEmail, archivo });
      return res.status(500).json({ error: 'No pudimos preparar tu certificado. Escribinos a info@sebabru.com.' });
    }

    functions.logger.info('Certificado descargado', { userEmail, archivo });
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${archivo}"`);
    // Es un dato personal: que no quede en cache de proxies ni del navegador.
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);

  } catch (error) {
    functions.logger.error('Error en descargarCertificado:', error.message);
    return res.status(500).json({ error: 'No pudimos preparar tu certificado. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// exports.manualEpub: entrega el Manual de Primer Año en EPUB.
//
// Lo lee el lector de /escuela/manual/ y es tambien la descarga. El archivo
// vive en functions/manual/, que no se publica en el hosting: asi no hay una
// URL que se pueda pasar de mano en mano.
//
// Quien puede: cualquier persona con sesion que tenga al menos un curso en
// usuarios/{mail}.cursos que NO este en MANUAL_EXCLUIDOS (y lxs admins). La
// regla es "alcanza con cualquier otro curso", no "hace falta la etiqueta
// manual": un curso nuevo habilita el manual solo, sin tocar nada aca. Si
// algun curso nuevo NO tiene que habilitarlo, hay que sumarlo a la lista.
// Lxs leads no pasan porque tienen cursos: [].
//
// El EPUB se arma con C:\dev\herramientas\armar_epub.py --sitio.
// -------------------------------------------------------
const MANUAL_EPUB = require('path').join(__dirname, 'manual', 'manual-primer-anio.epub');
const MANUAL_EXCLUIDOS = new Set(['cosito', 'leads', 'tarot', 'luna', 'lunas26', 'identidad']);
let manualEnMemoria = null;

// Quien puede ver el manual, en los dos formatos. Esta aca afuera y no escrito
// adentro de cada function a proposito: son dos puertas al mismo contenido, y
// dos copias del permiso son dos lugares donde se desincroniza.
async function puedeVerManual(decodedToken, userEmail) {
  if (decodedToken.admin === true) return true;
  const snap = await _db.collection('usuarios').doc(userEmail).get();
  const cursos = snap.exists && Array.isArray(snap.data().cursos) ? snap.data().cursos : [];
  return cursos.some((c) => !MANUAL_EXCLUIDOS.has(String(c).toLowerCase().trim()));
}

const MANUAL_SIN_ACCESO = 'El manual está disponible para estudiantes de la formación. Si creés que es un error, escribinos a info@sebabru.com.';

exports.manualEpub = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Iniciá sesión en la escuela para leer el manual.' });
  }

  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Tu sesión venció. Volvé a iniciarla.' });
  }

  if (!(await checkRateLimit('manualEpub', req, 30))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const userEmail = (decodedToken.email || '').toLowerCase().trim();
  if (!userEmail) return res.status(403).json({ error: 'Tu cuenta no tiene un mail asociado.' });

  try {
    if (!(await puedeVerManual(decodedToken, userEmail))) {
      return res.status(403).json({ error: MANUAL_SIN_ACCESO });
    }

    if (!manualEnMemoria) {
      try {
        manualEnMemoria = await require('fs').promises.readFile(MANUAL_EPUB);
      } catch (e) {
        functions.logger.error('Falta el EPUB del manual en el deploy', { ruta: MANUAL_EPUB });
        return res.status(500).json({ error: 'No pudimos abrir el manual. Escribinos a info@sebabru.com.' });
      }
    }

    functions.logger.info('Manual entregado', { userEmail });
    res.set('Content-Type', 'application/epub+zip');
    res.set('Content-Disposition', 'attachment; filename="manual-primer-anio-seba-bru.epub"');
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).send(manualEnMemoria);
  } catch (error) {
    functions.logger.error('Error en manualEpub:', error.message);
    return res.status(500).json({ error: 'No pudimos abrir el manual. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// exports.manualPdf: entrega el manual en PDF, para imprimir.
//
// Es la MISMA puerta que manualEpub (puedeVerManual) y otro archivo: A4 con dos
// paginas por hoja, pensado para imprimir a doble carilla. No contradice la
// decision del 19/11/2026 de que el manual se lee en linea y no se baja: lo que
// se baja es la version para imprimir, no el manual de la pantalla. El EPUB
// sigue sin descargarse.
//
// El PDF se arma en C:\dev\manual (manual-primer-anio-A4-2en1.pdf) y hay que
// copiarlo a functions/manual/ y redeployar esta function cada vez que cambia.
// Vive en functions/ y no en public/ por lo mismo que el EPUB: desde el hosting
// quedaria en una URL publica y cacheada por el CDN.
//
// OJO CON EL TAMANIO: una function v1 no puede contestar mas de 10 MB. El A4
// son 6,5 y entra, pero el margen es chico. Si el manual crece y el PDF pasa de
// ~9 MB, esto deja de funcionar y hay que ir a Cloud Storage con URL firmada.
// -------------------------------------------------------
const MANUAL_PDF = require('path').join(__dirname, 'manual', 'manual-primer-anio-A4-2en1.pdf');
let manualPdfEnMemoria = null;

exports.manualPdf = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Iniciá sesión en la escuela para bajar el manual.' });
  }

  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Tu sesión venció. Volvé a iniciarla.' });
  }

  // Tope mas bajo que el del EPUB (30): son 6,5 MB por pedido, no 0,5.
  if (!(await checkRateLimit('manualPdf', req, 10))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const userEmail = (decodedToken.email || '').toLowerCase().trim();
  if (!userEmail) return res.status(403).json({ error: 'Tu cuenta no tiene un mail asociado.' });

  try {
    if (!(await puedeVerManual(decodedToken, userEmail))) {
      return res.status(403).json({ error: MANUAL_SIN_ACCESO });
    }

    if (!manualPdfEnMemoria) {
      try {
        manualPdfEnMemoria = await require('fs').promises.readFile(MANUAL_PDF);
      } catch (e) {
        functions.logger.error('Falta el PDF del manual en el deploy', { ruta: MANUAL_PDF });
        return res.status(500).json({ error: 'No pudimos preparar el manual para imprimir. Escribinos a info@sebabru.com.' });
      }
    }

    functions.logger.info('Manual PDF entregado', { userEmail });
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', 'attachment; filename="manual-primer-anio-seba-bru-A4.pdf"');
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).send(manualPdfEnMemoria);
  } catch (error) {
    functions.logger.error('Error en manualPdf:', error.message);
    return res.status(500).json({ error: 'No pudimos preparar el manual para imprimir. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// exports.baja: saca una direccion de la lista de correo.
//
// La llama /baja/ con JavaScript, no el enlace del mail directamente. Es a
// proposito: Gmail y Outlook pre-cargan los enlaces para analizarlos, asi
// que un GET que da de baja se dispararia con que un escaner mire el mail.
// Los escaneres no ejecutan JavaScript.
//
// Idempotente: si la direccion no esta en ninguna lista, contesta ok igual.
// Y no dice nunca si la direccion existia, para que el endpoint no sirva
// para averiguar si un mail ajeno esta suscrito.
// -------------------------------------------------------
exports.baja = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('baja', req, 10))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const email = sanitizeTexto(req.body?.email, 200).toLowerCase();
  const token = sanitizeTexto(req.body?.token, 100);
  if (!EMAIL_VALIDO.test(email) || !token) {
    return res.status(400).json({ error: 'token_invalido' });
  }

  const esperado = tokenDeBaja(email);
  if (!esperado) {
    functions.logger.error('Falta BAJA_SECRET: no se puede procesar una baja.');
    await custodiar({
      endpoint: 'baja', motivo: 'falta_baja_secret', gravedad: 'grave',
      datos: { email }, contacto: { email }, req,
    });
    return res.status(503).json({ error: 'no_configurado' });
  }

  let coincide = false;
  try {
    coincide = crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(token));
  } catch (_) {
    coincide = false; // longitudes distintas: timingSafeEqual tira
  }
  if (!coincide) {
    // Un token que no coincide casi siempre es un enlace que el cliente de
    // correo cortó en dos renglones, no alguien atacando. Y dejar a alguien
    // en la lista contra su voluntad es el unico caso de toda esta tanda con
    // consecuencia legal, asi que el pedido se guarda igual para darla a mano.
    functions.logger.warn('Baja con token invalido.', { dominio: email.split('@')[1] });
    await custodiar({
      endpoint: 'baja', motivo: 'token_invalido', gravedad: 'normal',
      datos: { email }, contacto: { email }, req,
    });
    return res.status(400).json({ error: 'token_invalido' });
  }

  try {
    // 1. Brevo. La marca de la blocklist es la que importa: vive en el
    //    contacto y sobrevive a una reimportacion futura de la planilla, asi
    //    que esta persona no vuelve a entrar sola. Quitarlo de la lista
    //    ademas mantiene los informes honestos.
    //    No frena los transaccionales de compra: esos salen por Gmail.
    await brevo.marcarBaja(email);

    // 2. Firestore, para que no diga lo contrario que Brevo. Si el documento
    //    siguiera en novedades:true, cualquier edicion futura del documento
    //    podria volver a suscribir a quien se dio de baja.
    //    Los dos triggers reaccionan al cambio del flag y llaman a
    //    quitarDeLista otra vez, que es idempotente.
    const ahora = admin.firestore.FieldValue.serverTimestamp();

    await _db.collection('suscripciones').doc(email).set({
      email, estado: 'baja', baja: ahora,
    }, { merge: true });

    const usuario = _db.collection('usuarios').doc(email);
    if ((await usuario.get()).exists) {
      await usuario.set({ novedades: false }, { merge: true });
    }

    const enTucarta = await _db.collection('tucarta_usuarios')
      .where('email', '==', email).limit(10).get();
    for (const doc of enTucarta.docs) {
      await doc.ref.set({ novedades: false }, { merge: true });
    }

    functions.logger.info('Baja procesada.', { dominio: email.split('@')[1] });
    return res.status(200).json({ ok: true });

  } catch (error) {
    // No hay cola de bajas, al reves que las altas: si Brevo no contesta, la
    // persona queda en la lista. Custodiarlo es lo que permite reintentarlo.
    functions.logger.error('Error al dar de baja:', error.message);
    await custodiar({
      endpoint: 'baja', motivo: 'no_se_pudo_dar_de_baja', gravedad: 'grave',
      datos: { email, error: error.message }, contacto: { email }, req,
    });
    return res.status(500).json({ error: 'fallo' });
  }
});

// =======================================================================
// AGENDA DE CONSULTAS
//
// El agendador propio: reemplaza al enlace de Google Appointment Schedules
// y al ida y vuelta por WhatsApp para fijar el dia y la hora de una sesion.
//
// La disponibilidad sale de tres lugares que se cruzan:
//   1. Las franjas por dia de la semana que Seba configura (agenda_config).
//   2. Lo que ya esta ocupado en su Google Calendar (freebusy).
//   3. Los turnos ya reservados por el sitio (agenda_turnos).
//
// Se entra de dos maneras: desde el formulario de consultas (el pedido ya
// existe y trae los datos) o derecho a /consultas/agenda/, para una segunda
// sesion de alguien de quien ya tenemos la carta.
// =======================================================================

// @googleapis/calendar son 180 archivos y hasta ahora los cargaban las 32
// functions al arrancar en frio, incluidas las 28 que no tienen nada que ver
// con la agenda. Se carga adentro de getCalendarClient.

// Argentina no tiene horario de verano desde 2009, asi que toda la agenda se
// calcula con un offset fijo. Es lo que permite generar los horarios con
// aritmetica de milisegundos y sin una libreria de zonas horarias. Si alguna
// vez vuelve el huso de verano, esto es lo primero que hay que tocar.
// Las reglas de disponibilidad viven en agenda-motor.js: las fechas, los
// tipos de turno, los bloqueos, los excepcionales y la proyeccion quincenal.
// Ese archivo no habla con Firestore ni con Calendar, y por eso se puede
// probar con `node --test functions/` en un segundo. Aca queda lo que sabe
// leer y escribir, que es lo que no se puede probar sin credenciales.
const motor = require('./agenda-motor');
// Lo usan dos trabajos programados: extenderSeries, aca abajo, y
// mantenerDespierto, al final del archivo. Va arriba de los dos porque un
// require en const no se iza: donde estaba antes, extenderSeries se
// ejecutaba primero y se encontraba con que onSchedule todavia no existia.
const { onSchedule } = require('firebase-functions/v2/scheduler');
const {
  AGENDA_OFFSET, AGENDA_ZONA, MAX_TURNO_MIN,
  msDeHoraLocal, diaLocal, horaLocal, isoLocal, diaDeSemana, sumarDias,
  minutosDeHora, idDeTurno, chocaCon, tipoDe,
} = motor;

// El Zoom fijo de las consultas, el mismo que ya va en el mail de
// confirmacion del formulario.
const AGENDA_ZOOM = 'https://us02web.zoom.us/j/8020861967?pwd=Gl9uLBofVZd0XmzTPhAHnQDc8RtnsE.1';
const AGENDA_ZOOM_ID = '802 086 1967';
const AGENDA_ZOOM_PASS = 'paso';
// El celular de Clari. Es el unico telefono de contacto del sitio: lo usan
// tambien los mails de inscripcion a las formaciones, mas arriba, aunque el
// nombre diga AGENDA.
const AGENDA_WHATSAPP_CLARI = '+5493544559877';
// El celular con el que se hace la videollamada de WhatsApp, una de las tres
// opciones del mail de la sesion online. Es el personal de Seba: va solo en
// ese mail, cuando el turno ya esta reservado, nunca en el del formulario.
const AGENDA_WHATSAPP_SEBA = '+5493544584122';

const AGENDA_CONFIG_POR_DEFECTO = {
  zona: AGENDA_ZONA,
  duracionMin: 120,
  // Aire entre una sesion y la siguiente (y entre una sesion y cualquier
  // otra cosa que haya en el calendario).
  bufferMin: 15,
  // Cada cuanto puede arrancar un turno dentro de una franja. Lo usa la
  // consulta de dos horas mientras no haya cadencia compartida.
  granularidadMin: 30,
  // La cadencia compartida: un solo ritmo de arranques para los dos tipos,
  // contado desde donde empieza cada franja. Con 75 (una hora de sesion mas
  // un cuarto de aire), un jueves de 14 a 18 da 14:00, 15:15 y 16:30, y una
  // consulta de dos horas arranca en esos mismos puntos: 14 a 16 o 15:15 a
  // 17:15. Es como funciona la agenda de Seba de verdad.
  //
  // Arranca apagada a proposito. Prenderla cambia los horarios que se le
  // ofrecen a quien pide una consulta (hoy, cada media hora), asi que es una
  // decision que se toma desde el panel y no algo que pasa solo en un deploy.
  cadenciaMin: null,
  // Nadie puede reservar para dentro de menos de esto.
  anticipacionHoras: 48,
  ventanaDias: 60,
  // Hasta donde se materializan los encuentros quincenales del
  // sesiones. Es mas larga que ventanaDias a proposito: el publico
  // reserva dentro de tres semanas, pero el horario de cada participante
  // tiene que estar tomado mas adelante que eso, o cualquier consulta se lo
  // lleva antes de que le toque. Es tambien lo que le da a la evaluacion
  // automatica del horario habitual varias fechas reales para mirar en lugar
  // de una.
  ventanaSeriesDias: 60,
  // Lo que cambia por tipo de turno (duracion, grilla, aire, anticipacion)
  // no se escribe aca: los valores de fabrica estan en agenda-motor.js y
  // agenda_config.tipos guarda unicamente lo que Seba le cambie.
  //
  // 0 = domingo. Arranca con lunes a viernes de 10 a 18; Seba lo cambia
  // desde /consultas/admin/ sin tocar codigo.
  semana: {
    '1': [{ desde: '10:00', hasta: '18:00' }],
    '2': [{ desde: '10:00', hasta: '18:00' }],
    '3': [{ desde: '10:00', hasta: '18:00' }],
    '4': [{ desde: '10:00', hasta: '18:00' }],
    '5': [{ desde: '10:00', hasta: '18:00' }],
  },
  pausado: false,
};

let _calendarClient;
// Mismo service account que escribe las planillas, con otro scope. Se arma
// un JWT propio porque el de Sheets ya quedo cacheado con el suyo: un JWT
// pide su token una vez y no vuelve a mirar la lista de scopes.
//
// Para que esto funcione hay dos pasos a mano, una sola vez: habilitar la
// Google Calendar API en el proyecto y autorizar la delegacion de dominio.
//
// Por que delegacion y no compartir el calendario: info@sebabru.com es una
// cuenta de Google Workspace, y la politica del dominio solo deja compartir
// calendarios con direcciones externas como "libre/ocupado". La cuenta de
// servicio vive en gserviceaccount.com, asi que para Workspace es externa y
// nunca podria escribir (comprobado el 2026-11-13: el desplegable de
// permisos aparece con todo gris menos libre/ocupado).
//
// Con AGENDA_IMPERSONAR la cuenta de servicio actua *como* esa persona, que
// es la forma prevista para Workspace, y de paso habilita dos cosas que una
// cuenta de servicio suelta no puede: crear el Meet de cada sesion y mandar
// la invitacion de Google a quien reserva.
//
// Sin AGENDA_IMPERSONAR sigue funcionando como cuenta de servicio comun,
// con un calendario compartido: asi esto no se rompe si alguna vez se
// vuelve atras.
function getCalendarClient() {
  if (_calendarClient) return _calendarClient;
  const { calendar: calendarApi } = require('@googleapis/calendar');
  const auth = new JWT({
    email: process.env.SHEETS_CLIENT_EMAIL,
    key: (process.env.SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/calendar'],
    subject: process.env.AGENDA_IMPERSONAR || undefined,
  });
  _calendarClient = calendarApi({ version: 'v3', auth });
  return _calendarClient;
}

// Actuando como Seba se puede invitar y crear Meet; como cuenta de servicio
// suelta, no (Google contesta "Service accounts cannot invite attendees").
function agendaActuaComoSeba() {
  return Boolean(process.env.AGENDA_IMPERSONAR);
}

function calendarioDeTurnos() {
  return process.env.AGENDA_CALENDAR_ID || 'primary';
}

// De donde se lee la ocupacion. Por defecto, el mismo calendario donde se
// escriben los turnos; con AGENDA_CALENDARIOS_OCUPACION se pueden sumar
// otros (por ejemplo el personal de Seba, si los turnos van a uno aparte).
function calendariosDeOcupacion() {
  const extra = (process.env.AGENDA_CALENDARIOS_OCUPACION || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  return [...new Set([calendarioDeTurnos(), ...extra])];
}

// -------------------------------------------------------
// Token del pedido. Mismo patron que tokenDeBaja: sin el, cualquiera podria
// abrir la agenda de otra persona cambiando el id en la URL (y verle el
// nombre, el mail y el telefono).
// -------------------------------------------------------
function tokenDeAgenda(pedidoId) {
  const secreto = process.env.AGENDA_SECRET;
  if (!secreto) return null;
  return crypto.createHmac('sha256', secreto).update(String(pedidoId)).digest('hex').slice(0, 24);
}

function tokenDeAgendaValido(pedidoId, token) {
  const esperado = tokenDeAgenda(pedidoId);
  if (!esperado || !token) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(String(token)));
  } catch (_) {
    return false; // longitudes distintas: timingSafeEqual tira
  }
}

function urlDeAgenda(pedidoId) {
  const t = tokenDeAgenda(pedidoId);
  // El dominio va escrito, no por SITE_URL: esa variable tiene el
  // sebabru-e5563.web.app que usan las vueltas de los pagos, y este enlace
  // va en un mail que lee una persona.
  const base = 'https://sebabru.com';
  if (!t) return `${base}/consultas/agenda/`;
  return `${base}/consultas/agenda/?p=${encodeURIComponent(pedidoId)}&t=${t}`;
}

// -------------------------------------------------------
// Configuracion y bloqueos: lo publicado y el borrador
//
// La agenda tiene dos versiones de su configuracion.
//
//   agenda_config/general   lo que ve la gente. No cambia nunca sola: la
//                           unica forma de tocarla es apretar Publicar.
//   agenda_config/borrador  donde Seba trabaja, y lo unico que lee la vista
//                           previa del panel.
//
// Existe porque antes configurar y publicar eran la misma accion: cambiar la
// cadencia para ver que pasaba se lo cambiaba de verdad a quien estuviera
// eligiendo un horario en ese momento. Con el borrador se puede probar.
//
// Los bloqueos y los excepcionales no se duplican enteros: cada documento
// lleva `borrador: true` mientras no este publicado. El publico los saltea.
// -------------------------------------------------------
const MODO_PUBLICADO = 'general';
const MODO_BORRADOR = 'borrador';

async function leerConfigAgenda(modo = MODO_PUBLICADO) {
  const ref = _db.collection('agenda_config');
  let snap = await ref.doc(modo).get();

  // Un borrador que todavia no existe arranca como copia de lo publicado. Es
  // lo que hace que la primera vez que se abre el panel no aparezca una
  // configuracion de fabrica que no tiene nada que ver con la de Seba.
  if (!snap.exists && modo === MODO_BORRADOR) snap = await ref.doc(MODO_PUBLICADO).get();

  const guardada = snap.exists ? snap.data() : {};
  const config = { ...AGENDA_CONFIG_POR_DEFECTO, ...guardada };
  // La semana se reemplaza entera, no se mezcla: si Seba deja un dia sin
  // franjas, ese dia tiene que quedar cerrado, no volver al valor de fabrica.
  config.semana = (guardada && guardada.semana) ? guardada.semana : AGENDA_CONFIG_POR_DEFECTO.semana;
  return config;
}

// En modo borrador se ve todo (lo publicado mas lo que esta en preparacion),
// porque el borrador es el estado completo que quedaria al publicar, no la
// lista de los cambios.
function esDelModo(dato, modo) {
  return modo === MODO_BORRADOR || dato.borrador !== true;
}

async function leerBloqueos(modo = MODO_PUBLICADO) {
  const snap = await _db.collection('agenda_bloqueos').get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(b => b && b.desde && b.hasta && esDelModo(b, modo));
}

async function leerExcepcionales(modo = MODO_PUBLICADO) {
  const snap = await _db.collection('agenda_excepcionales').get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(e => e && e.desde && e.hasta && esDelModo(e, modo));
}

// Los encuentros habituales vigentes, para que el motor no ofrezca el horario
// de nadie.
//
// No lleva `modo`, y es a proposito: las series no tienen borrador y no
// deberian tenerlo. El horario que alguien tiene desde hace anios no es
// configuracion en preparacion, y un espacio comprometido no puede depender
// de que alguien se acuerde de publicar.
//
// La igualdad es sobre un solo campo, el mismo que usa el trabajo diario que
// las materializa: asi lo que se protege y lo que se crea son exactamente el
// mismo conjunto.
// Activas Y pausadas, y por eso no se filtra por estado.
//
// Las pausadas tienen que llegar al motor porque su espacio es justamente el
// que se vuelve a ofrecer: pausar significa que esa persona no viene por un
// tiempo. Si no llegaran, el hueco de una pausa no se le ofreceria a nadie.
// `tramosDeSeries` las ignora para proteger, asi que traerlas no cierra nada
// que antes estuviera abierto.
//
// Es la MISMA lista en los cuatro lugares que la piden -- lo que se ofrece, lo
// que se revalida al reservar, el ensayo de una adopcion y el calendario del
// panel -- a proposito: con listas distintas, confirmar un horario contestaria
// `slot_ocupado` contra un calendario que se veia libre.
//
// El barrido que materializa tiene su propia consulta por 'activa' y no usa
// esta: una serie pausada no debe crear encuentros.
async function leerSeriesVigentes() {
  const snap = await _db.collection('agenda_series').get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(s => !s.estado || s.estado === 'activa' || s.estado === 'pausada');
}

// De todo lo ocupado, los turnos que dio el sitio: son los unicos que traen
// id. Lo usa la regla del extra unico por dia, que tiene que distinguir una
// reserva de un evento cualquiera del calendario de Seba.
function soloReservas(ocupados) {
  return (ocupados || []).filter(o => o && o.length > 2 && o[2]);
}

// -------------------------------------------------------
// Ocupacion: lo que dice Google Calendar mas los turnos que ya dio el sitio.
// Devuelve intervalos [desde, hasta] en milisegundos.
// -------------------------------------------------------
// `salida` es opcional y sirve para una sola cosa: devolver, sin repetir la
// consulta a agenda_turnos, que ocurrencias de que serie ya tienen un turno
// creado (`salida.materializadas`, un Set de "<serieId>|<ocurrencia>").
//
// El motor lo usa para no proteger por regla un encuentro que ya existe: si
// ese turno se cancelo o se movio, su horario viejo tiene que volver a
// ofrecerse, y la regla lo taparia para siempre. Por eso se cuentan los
// documentos de cualquier estado, no solo los reservados.
async function ocupacionEntre(desdeMs, hastaMs, salida = null) {
  // Las dos consultas son independientes y la de Google es la lenta (medio
  // segundo largo contra la API de Calendar). En fila, la persona esperaba
  // una despues de la otra para ver el calendario; en paralelo paga solo la
  // mas lenta de las dos.
  const [respCalendar, turnos] = await Promise.all([
    getCalendarClient().freebusy.query({
      requestBody: {
        timeMin: new Date(desdeMs).toISOString(),
        timeMax: new Date(hastaMs).toISOString(),
        timeZone: 'UTC',
        items: calendariosDeOcupacion().map(id => ({ id })),
      },
    }).catch(e => {
      // Sin Calendar no se inventa disponibilidad: es preferible no ofrecer
      // nada a ofrecer un horario encima de algo que Seba ya tenia.
      functions.logger.error('No se pudo leer la ocupacion de Calendar', e.message);
      throw new Error('calendar_no_disponible');
    }),
    // Los turnos del sitio tambien crean un evento en Calendar, asi que esto
    // es redundante casi siempre. Casi: si la creacion del evento fallo, el
    // turno existe igual y el horario no se puede volver a ofrecer.
    _db.collection('agenda_turnos')
      .where('inicio', '>=', new Date(desdeMs))
      .where('inicio', '<=', new Date(hastaMs))
      .get(),
  ]);

  if (salida) {
    salida.materializadas = new Set();
    // Las ocurrencias cuyo turno existe pero ya no esta reservado: cancelado
    // por la persona, por el admin, o `canceladoPor: 'reprogramacion'`, que es
    // el encuentro movido a otro horario. Es lo que el motor necesita para
    // volver a ofrecer ese espacio, y lo que lo distingue de un espacio que
    // sigue siendo de alguien.
    //
    // Sale de la misma pasada sobre los mismos documentos: no cuesta una
    // consulta mas. Y es subconjunto de `materializadas`, asi que
    // `tramosDeSeries` ya deja de proteger todo lo que esta aca.
    salida.liberadas = new Set();
    for (const doc of turnos.docs) {
      const t = doc.data();
      if (!t.serieId || !t.ocurrencia) continue;
      const clave = `${t.serieId}|${t.ocurrencia}`;
      salida.materializadas.add(clave);
      if (t.estado !== 'reservado') salida.liberadas.add(clave);
    }
  }

  const ocupados = [];
  for (const info of Object.values(respCalendar.data.calendars || {})) {
    for (const hueco of (info.busy || [])) {
      ocupados.push([Date.parse(hueco.start), Date.parse(hueco.end)]);
    }
  }
  for (const doc of turnos.docs) {
    const t = doc.data();
    if (t.estado !== 'reservado') continue;
    // El tercer elemento es el id del documento, y solo lo traen los turnos
    // del sitio: los huecos que vienen de Calendar no tienen ninguno.
    //
    // Hace falta para poder sacar un turno puntual de la ocupacion -- el que
    // la persona esta soltando al reprogramar -- sin DERIVAR su id desde el
    // horario. Derivarlo es lo que se hacia antes, y se rompe en cuanto dos
    // turnos comparten el mismo instante: el id calculado matchea a los dos y
    // se saca de la ocupacion uno que nadie solto.
    //
    // chocaCon destructura [a, b] e ignora el resto, asi que el motor no se
    // entera de que esto esta aca.
    ocupados.push([t.inicio.toMillis(), t.fin.toMillis(), doc.id]);
  }

  return ocupados;
}


// -------------------------------------------------------
// La planilla. Para un pedido que vino del formulario se actualizan las dos
// celdas de su fila; para uno directo se escribe una fila nueva.
// -------------------------------------------------------
const AGENDA_COL_DIA = 'Día de la sesión';
const AGENDA_COL_HORA = 'Hora de la sesión';

function letraDeColumna(indice) {
  let n = indice + 1, letra = '';
  while (n > 0) {
    const resto = (n - 1) % 26;
    letra = String.fromCharCode(65 + resto) + letra;
    n = Math.floor((n - 1) / 26);
  }
  return letra;
}

// En que numero de fila esta el pedido, buscandolo por su id en la columna
// que lo lleva. Devuelve null si no lo encuentra, que es lo que pasa con los
// pedidos anteriores a esta columna.
//
// Esto existe porque el numero de fila guardado en agenda_pedidos es un
// rango absoluto: si alguien borra o inserta una fila del medio de la hoja a
// mano, las de abajo se mueven y el numero guardado empieza a apuntar a otra
// persona. Un id no se mueve.
async function filaDelPedido(sheets, spreadsheetId, hoja, titulos, pedidoId) {
  if (!pedidoId) return null;
  const col = titulos.indexOf(AGENDA_COL_PEDIDO);
  if (col < 0) return null;

  const letra = letraDeColumna(col);
  const resp = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${hoja}!${letra}:${letra}`,
  });
  const valores = (resp.data.values || []).map(f => (f && f[0]) || '');
  const i = valores.indexOf(pedidoId);
  // +1 porque Sheets cuenta las filas desde 1 y el array desde 0.
  return i < 0 ? null : i + 1;
}

async function escribirSesionEnPlanilla(pedido, inicioMs, pedidoId) {
  const spreadsheetId = process.env.SHEETS_SPREADSHEET_CONSULTAS;
  if (!spreadsheetId) throw new Error('Falta SHEETS_SPREADSHEET_CONSULTAS');
  const sheets = getSheetsClient();
  const hoja = 'Consultas';
  const config = FORMULARIOS_INSCRIPCION.consultas;

  // Se asegura que las tres columnas propias existan sin pisar las que Seba
  // agrego a mano (la hoja es columnasPorEncabezado por eso mismo). La del
  // id aparece sola en la primera escritura: asegurarHojaInscripcion agrega
  // al final los titulos que falten.
  const encabezados = [
    config.etiquetaFecha,
    ...config.campos.map(c => c.label),
    config.columnaCarta,
    ...Object.keys(config.columnasFijas || {}),
    ...(config.camposFinales || []).map(c => c.label),
    AGENDA_COL_PEDIDO, AGENDA_COL_DIA, AGENDA_COL_HORA,
  ];
  const titulos = await asegurarHojaInscripcion(sheets, spreadsheetId, hoja, encabezados, true);

  const dia = new Date(inicioMs).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
  const hora = horaLocal(inicioMs);

  // Primero por id, que es lo que no se mueve. Si no aparece (un pedido
  // anterior a la columna), se cae al numero guardado, que es lo que se hacia
  // antes.
  const porId = await filaDelPedido(sheets, spreadsheetId, hoja, titulos, pedidoId);
  const guardada = /![A-Z]+(\d+)/.exec(pedido.filaPlanilla || '');
  const nro = porId || (guardada ? Number(guardada[1]) : null);

  if (nro) {
    if (!porId) {
      // Vale saber cuando pasa: es el unico caso que todavia depende del
      // numero de fila, y deberia desaparecer solo con el tiempo.
      functions.logger.info('Fila encontrada por el numero guardado, no por id', { pedidoId, nro });
    }
    const datos = [];
    for (const [titulo, valor] of [[AGENDA_COL_DIA, dia], [AGENDA_COL_HORA, hora]]) {
      const i = titulos.indexOf(titulo);
      if (i < 0) continue;
      datos.push({ range: `${hoja}!${letraDeColumna(i)}${nro}`, values: [[valor]] });
    }
    if (datos.length) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId,
        requestBody: { valueInputOption: 'RAW', data: datos },
      });
    }
    return;
  }

  // Sin fila que actualizar. Una fila nueva se agrega solo si el pedido
  // nacio en la agenda suelta: un pedido que vino del formulario YA tiene su
  // fila, y si no la encontramos es porque algo fallo antes. Agregar otra
  // deja dos filas de la misma persona en la planilla y nadie se entera.
  //
  // Antes esto se decidia por filaPlanilla vacio, que es justo lo que pasa
  // cuando algo salio mal. Ahora lo decide el origen, que es un hecho del
  // pedido y no el sintoma de una falla.
  if (pedido.origen !== 'directo') {
    throw new Error('pedido de formulario sin filaPlanilla: no se agrega una fila nueva');
  }

  // Pedido directo: se escribe una fila nueva con lo poco que sabemos. La
  // carta ya la tenemos de la sesion anterior.
  const porTitulo = {
    [config.etiquetaFecha]: new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour12: false }),
    Nombre: pedido.nombre || '',
    'Teléfono': pedido.telefono || '',
    Email: pedido.email || '',
    Modalidad: pedido.modalidad || '',
    [config.columnaCarta]: 'Ya la tiene',
    Regalo: 'No',
    [AGENDA_COL_PEDIDO]: pedidoId || '',
    [AGENDA_COL_DIA]: dia,
    [AGENDA_COL_HORA]: hora,
  };
  const escrito = await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${hoja}!A:A`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [titulos.map(t => (t in porTitulo ? porTitulo[t] : ''))] },
  });
  // Se devuelve donde quedo para guardarlo en el pedido: si despues mueve
  // la sesion, se actualiza esta fila en vez de escribir otra igual.
  return escrito.data?.updates?.updatedRange || null;
}

// -------------------------------------------------------
// Mails del turno. Van por nodemailer/Gmail como todos los transaccionales
// (Brevo es para la newsletter), pero NO en linea: se encolan en
// mails_salientes y los manda el trigger enviarMailEncolado.
//
// Importa mas aca que en otros lados: reservarTurno mandaba dos mails
// seguidos por SMTP -- el de la persona con el .ics y el aviso interno --
// antes de contestar. Son varios segundos mirando "Agendando..." para que
// salga un aviso que quien reserva no va a leer. Ver mails.js.
// -------------------------------------------------------
function textoFechaLarga(ms) {
  return new Date(ms).toLocaleDateString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    weekday: 'long', day: 'numeric', month: 'long',
  });
}

// Para el asunto de los avisos internos: "vie 12/12 16:00". Corto a
// proposito, que es lo que se ve en la lista del celular sin abrir el mail.
function fechaCortaDeTurno(ms) {
  // El dia y el mes se arman con diaLocal y no con Intl: es-AR los separa
  // con guiones ("sab 12-12") y en el asunto se leen mejor con barra.
  const [, mes, dia] = diaLocal(ms).split('-');
  const semana = new Intl.DateTimeFormat('es-AR', { timeZone: AGENDA_ZONA, weekday: 'short' })
    .format(new Date(ms)).replace('.', '');
  return `${semana} ${dia}/${mes} ${horaLocal(ms)}`;
}

function marcaIcs(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// El .ics es lo que reemplaza a la invitacion de Google: un service account
// sin delegacion de dominio no puede sumar invitados a un evento, asi que la
// persona agrega la sesion a su calendario desde el adjunto.
function archivoIcs(turnoId, inicioMs, finMs, lugar, descripcion) {
  const lineas = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Seba Bru Astrologia//Agenda//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${turnoId}@sebabru.com`,
    `DTSTAMP:${marcaIcs(Date.now())}`,
    `DTSTART:${marcaIcs(inicioMs)}`,
    `DTEND:${marcaIcs(finMs)}`,
    'SUMMARY:Sesión de astrología con Seba Bru',
    `DESCRIPTION:${String(descripcion).replace(/\n/g, '\\n')}`,
    `LOCATION:${lugar}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lineas.join('\r\n');
}

// Donde es el encuentro. Si el evento trajo un Meet propio, ese gana: es un
// enlace por sesion. Si no, el Zoom fijo de siempre.
function datosDelEncuentro(modalidad, meet) {
  if (modalidad === 'Presencial') {
    return {
      lugar: 'Presencial',
      htmlPersona: `El encuentro es presencial. Pedile la información sobre cómo llegar a Clari: ${escapeHtml(AGENDA_WHATSAPP_CLARI)}.`,
      textoEvento: `Presencial. Contacto de Clari: ${AGENDA_WHATSAPP_CLARI}`,
    };
  }
  if (meet) {
    return {
      lugar: meet,
      htmlPersona: `El encuentro es por Google Meet, con este enlace:<br><a href="${meet}">${meet}</a>`,
      textoEvento: `Google Meet: ${meet}`,
    };
  }
  return {
    lugar: AGENDA_ZOOM,
    htmlPersona: `El encuentro es por Zoom, con este enlace:<br><a href="${AGENDA_ZOOM}">${AGENDA_ZOOM}</a><br>Meeting ID: ${AGENDA_ZOOM_ID}<br>Passcode: ${AGENDA_ZOOM_PASS}`,
    textoEvento: `Zoom: ${AGENDA_ZOOM} (ID ${AGENDA_ZOOM_ID}, passcode ${AGENDA_ZOOM_PASS})`,
  };
}

async function avisarTurnoReservado(pedido, pedidoId, inicioMs, finMs, turnoId, meet) {
  const encuentro = datosDelEncuentro(pedido.modalidad, meet);
  const cuando = `${textoFechaLarga(inicioMs)} a las ${horaLocal(inicioMs)}`;
  const enlace = urlDeAgenda(pedidoId);

  const ics = archivoIcs(
    turnoId, inicioMs, finMs, encuentro.lugar,
    `Sesión de astrología con Seba Bru.\n${encuentro.textoEvento}`
  );

  // El saludo solo lleva el nombre si hay nombre: con un pedido sin nombre,
  // "Hola, :" queda peor que "Hola:".
  const saludo = pedido.nombre ? `Hola, ${escapeHtml(pedido.nombre)}:` : 'Hola:';
  const presencial = pedido.modalidad === 'Presencial';
  const duracion = Math.round((finMs - inicioMs) / 60000);

  // Redaccion de Seba, en plural (pedido del 2026-11-15). Presencial y
  // online comparten la mitad; lo que cambia son las recomendaciones de
  // antes del encuentro y como se llega a el. La direccion de la chacra y
  // el celular personal NO estan aca: esas indicaciones las manda Seba a
  // mano cuando confirma el pago (decision del 2026-11-15).
  const preparacion = '<strong>Preparación previa:</strong> durante estos días podés darte un espacio para observar qué cosas sentís trabadas o bloqueadas en tu vida y qué deseos quisieras encontrar o sostener con más facilidad. No es obligatorio trabajar sobre esto después, pero es una linda invitación para ir entrando en tema.';

  const recomendaciones = presencial
    ? [
      'Te dejamos una recomendación para antes de nuestro encuentro:',
      preparacion,
    ]
    : [
      'Antes de nuestro encuentro, te compartimos algunas recomendaciones para que puedas aprovechar al máximo la sesión:',
      '<strong>El espacio:</strong> procurá estar en un ambiente tranquilo donde no te interrumpan, idealmente un lugar cómodo en el que puedas sentarte y relajarte.',
      '<strong>Elementos útiles:</strong> tené a mano un vaso de agua, pañuelos y un anotador por si querés tomar nota.',
      preparacion,
    ];

  // Las tres opciones para conectarse: el Zoom fijo, la videollamada de
  // WhatsApp y el Meet de esta sesion, que existe porque la agenda lo crea
  // actuando como Seba (delegacion de dominio).
  const acceso = presencial
    ? '<strong>Cómo llegar:</strong> una vez confirmado el pago te enviamos las indicaciones exactas para llegar.'
    : '<strong>Link de acceso:</strong> elegí el medio que te quede más cómodo y avisanos cuál preferís.<br>'
      + `Por Zoom: <a href="${AGENDA_ZOOM}">${AGENDA_ZOOM}</a><br>Meeting ID: ${AGENDA_ZOOM_ID} / Passcode: ${AGENDA_ZOOM_PASS}<br>`
      + `Por videollamada de WhatsApp, a este celular: ${AGENDA_WHATSAPP_SEBA}`
      + (meet ? `<br>Por Google Meet: <a href="${meet}">${meet}</a>` : '');

  const parrafos = [
    saludo,
    `Te confirmamos que tu consulta ${presencial ? 'presencial en Villa de las Rosas' : 'online'} quedó agendada para el <strong>${escapeHtml(cuando)} h</strong> (hora de Argentina). Dura ${duracion} minutos.`,
    ...recomendaciones,
    'Algunos detalles importantes:',
    '<strong>Grabación:</strong> si querés tener el registro del encuentro, se puede grabar la sesión. Solo tenés que pedirlo ese mismo día, cuando comience.',
    acceso,
    `<strong>Cancelaciones o cambios:</strong> si por algún motivo no podés asistir, avisanos lo antes posible para reagendar el turno sin costo. Tené en cuenta que si el aviso es con menos de 48 horas de anticipación, se deberá abonar igualmente el 50 % del valor de la sesión. Podés reprogramarla o cancelarla desde acá:<br><a href="${enlace}">${enlace}</a>`,
    'Te adjuntamos el archivo para que agregues la sesión a tu calendario.',
    `Cualquier duda previa que tengas, respondé este mail o escribinos al ${AGENDA_WHATSAPP_CLARI}.`,
    '¡Nos vemos pronto!<br>Seba',
  ];

  await mails.encolarMail(_db, {
    motivo: 'turno-reservado',
    para: pedido.email,
    asunto: `Tu sesión — ${cuando}, hora de Argentina`,
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        ${parrafos.map((t) => `<p>${t}</p>`).join('')}
        ${pieDeMail()}
      </div>
    `,
    texto: textoDeParrafos(parrafos),
    adjuntos: [{ filename: 'sesion-seba-bru.ics', content: ics, contentType: 'text/calendar; charset=utf-8; method=PUBLISH' }],
  });

  await mails.encolarMail(_db, {
    motivo: 'turno-reservado-aviso',
    para: AVISOS_INSCRIPCION,
    asunto: asuntoDeAviso(['Consulta agendada', pedido.modalidad, pedido.nombre, fechaCortaDeTurno(inicioMs)]),
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;">
        <h2 style="color:#249b95;">Turno reservado</h2>
        <table style="width:100%;border-collapse:collapse;margin-top:16px;">
          <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;width:180px;">Cuándo</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(cuando)}</td></tr>
          <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Nombre</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(pedido.nombre || '—')}</td></tr>
          <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Email</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(pedido.email || '—')}</td></tr>
          <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Teléfono</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(pedido.telefono || '—')}</td></tr>
          <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Modalidad</td><td style="padding:10px;border-bottom:1px solid #eee;">${escapeHtml(pedido.modalidad || '—')}</td></tr>
          <tr><td style="padding:10px;border-bottom:1px solid #eee;color:#888;">Entró por</td><td style="padding:10px;border-bottom:1px solid #eee;">${pedido.origen === 'directo' ? 'La agenda suelta (segunda sesión)' : 'El formulario de consultas'}</td></tr>
        </table>
      </div>
    `,
  });
}

async function avisarTurnoCancelado(pedido, pedidoId, inicioMs, porQuien) {
  const cuando = `${textoFechaLarga(inicioMs)} a las ${horaLocal(inicioMs)}`;
  const enlace = urlDeAgenda(pedidoId);

  if (pedido.email) {
    const parrafos = [
      pedido.nombre ? `Hola, ${escapeHtml(pedido.nombre)}:` : 'Hola:',
      `Tu sesión del <strong>${escapeHtml(cuando)}</strong> quedó cancelada.`,
      `Cuando quieras, elegí otro día y otra hora acá:<br><a href="${enlace}">${enlace}</a>`,
      'Si fue un error o necesitás que la reprogramemos, respondé este mail.',
      'Seba',
    ];
    await mails.encolarMail(_db, {
      motivo: 'turno-cancelado',
      para: pedido.email,
      asunto: `Se canceló tu sesión — ${cuando}`,
      html: `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
          ${parrafos.map((t) => `<p>${t}</p>`).join('')}
          ${pieDeMail()}
        </div>
      `,
      texto: textoDeParrafos(parrafos),
    });
  }

  await mails.encolarMail(_db, {
    motivo: 'turno-cancelado-aviso',
    para: AVISOS_INSCRIPCION,
    asunto: asuntoDeAviso(['Consulta cancelada', pedido.modalidad, pedido.nombre, fechaCortaDeTurno(inicioMs)]),
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;">
        <p>Se canceló el turno del <strong>${escapeHtml(cuando)}</strong> de ${escapeHtml(pedido.nombre || '—')} (${escapeHtml(pedido.email || '—')}).</p>
        <p>Lo canceló: ${porQuien === 'admin' ? 'Seba, desde el panel' : 'la persona, desde la agenda'}.</p>
      </div>
    `,
  });
}

// -------------------------------------------------------
// Crear y borrar el evento en el calendario de Seba.
// -------------------------------------------------------
// El color dice que clase de encuentro es. Son los dos que Seba ya venia
// usando a mano en su calendario, asi que lo que crea el sitio se ve igual
// que lo que creo el: Banana para las sesiones y Tangerine para las
// consultas. Los numeros son los de la paleta de eventos de Google Calendar.
const COLOR_DE_TIPO = {
  'una-hora': '5',  // amarillo
  'dos-horas': '6', // naranja
};

async function crearEventoDeTurno(sujeto, inicioMs, finMs, turnoId, tipoId) {
  const cal = getCalendarClient();
  const comoSeba = agendaActuaComoSeba();
  const online = sujeto.modalidad !== 'Presencial';

  const cuerpo = {
    // Solo el nombre. Que clase de encuentro es lo dice el color, no el
    // titulo: en la semana de Seba el calendario se lee de un vistazo, y
    // "Sesion — " repetido catorce veces solo tapa el unico dato que cambia.
    summary: sujeto.nombre || sujeto.email || 'sin nombre',
    // El color va igual si falta el tipo: sin el, el evento sale del color de
    // la agenda y se confunde con cualquier otra cosa.
    colorId: COLOR_DE_TIPO[tipoId] || COLOR_DE_TIPO['dos-horas'],
    description: [
      `${sujeto.nombre || ''} · ${sujeto.email || ''} · ${sujeto.telefono || ''}`,
      `Modalidad: ${sujeto.modalidad || '—'}`,
      '',
      sujeto.enlacePersonal ? `Agenda de la persona: ${sujeto.enlacePersonal}` : '',
    ].filter(Boolean).join('\n'),
    start: { dateTime: isoLocal(inicioMs), timeZone: AGENDA_ZONA },
    end: { dateTime: isoLocal(finMs), timeZone: AGENDA_ZONA },
  };

  // Actuando como Seba, quien reserva entra como invitado y recibe la
  // invitacion de Google, con su boton de confirmar y sus recordatorios.
  if (comoSeba && sujeto.email) {
    cuerpo.attendees = [{ email: sujeto.email, displayName: sujeto.nombre || undefined }];
  }
  // Y cada sesion online tiene su Meet en vez del Zoom compartido.
  //
  // Si la persona tiene un encuentro habitual, la reunion es SIEMPRE la misma:
  // `sujeto.conferencia` es la que quedo guardada en su serie y se copia a
  // este evento. Lo que no sirve para eso es el `requestId`, que solo hace
  // idempotente el reintento del mismo evento: con uno por turno, cada
  // encuentro estrenaba link y mover uno de horario le estrenaba otro, asi que
  // el enlace que la persona tenia guardado dejaba de servir.
  //
  // Una consulta suelta sigue estrenando reunion, que es lo que corresponde:
  // no hay un vinculo que la reuse.
  const reusa = conferenciaCopiable(sujeto.conferencia);
  if (comoSeba && online) {
    cuerpo.conferenceData = reusa || {
      createRequest: {
        // Con el id del turno, un reintento no crea dos reuniones.
        requestId: `turno-${turnoId}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    };
  } else {
    cuerpo.location = datosDelEncuentro(sujeto.modalidad).lugar;
  }

  const insertar = () => cal.events.insert({
    calendarId: calendarioDeTurnos(),
    requestBody: cuerpo,
    // Sin esto Google ignora el pedido de conferencia, sin avisar.
    conferenceDataVersion: cuerpo.conferenceData ? 1 : 0,
    sendUpdates: cuerpo.attendees ? 'all' : 'none',
  });

  let r;
  try {
    r = await insertar();
  } catch (e) {
    // La reunion guardada puede estar muerta (Seba borro el evento que la
    // tenia). Un Meet viejo no puede impedir que el encuentro exista: se pide
    // una nueva y el llamador la guarda en la serie.
    if (!reusa) throw e;
    functions.logger.warn('No se pudo reusar el Meet de la serie, se pide otro', {
      turnoId, error: e.message,
    });
    cuerpo.conferenceData = {
      createRequest: {
        requestId: `turno-${turnoId}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    };
    r = await insertar();
  }

  return {
    eventId: r.data.id,
    meet: r.data.hangoutLink || null,
    conferencia: conferenciaCopiable(r.data.conferenceData),
  };
}

// Lo que hace falta para volver a usar la misma reunion en otro evento, y nada
// mas. El `createRequest` que viene en la respuesta de Google queda afuera a
// proposito: reenviarlo seria pedir otra reunion en lugar de copiar esta.
function conferenciaCopiable(c) {
  if (!c || !c.conferenceId) return null;
  const copia = { conferenceId: c.conferenceId };
  if (c.conferenceSolution) copia.conferenceSolution = c.conferenceSolution;
  if (c.entryPoints) copia.entryPoints = c.entryPoints;
  return copia;
}

async function borrarEventoDeTurno(eventId) {
  if (!eventId) return;
  try {
    await getCalendarClient().events.delete({
      calendarId: calendarioDeTurnos(),
      eventId,
      // Si la persona esta como invitada, que Google le avise que se
      // cancelo: nuestro mail de cancelacion sale igual, pero asi tambien
      // le desaparece de su propio calendario.
      sendUpdates: agendaActuaComoSeba() ? 'all' : 'none',
    });
  } catch (e) {
    // Si el evento ya no esta (lo borro Seba a mano), no es un error.
    functions.logger.warn('No se pudo borrar el evento del turno', { eventId, error: e.message });
  }
}

// -------------------------------------------------------
// Leer el pedido a partir de ?p=&t=. Devuelve null si el token no cierra.
// -------------------------------------------------------
async function pedidoDeAgenda(pedidoId, token) {
  if (!pedidoId || !tokenDeAgendaValido(pedidoId, token)) return null;
  const snap = await _db.collection('agenda_pedidos').doc(String(pedidoId)).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() };
}

// El turno vigente de un pedido, tal como lo muestra la pagina.
async function turnoDelPedido(pedido) {
  if (!pedido.turnoId) return null;
  const snap = await _db.collection('agenda_turnos').doc(pedido.turnoId).get();
  if (!snap.exists || snap.data().estado !== 'reservado') return null;
  const t = snap.data();
  return {
    id: snap.id,
    inicio: isoLocal(t.inicio.toMillis()),
    fin: isoLocal(t.fin.toMillis()),
    modalidad: t.modalidad || pedido.modalidad || '',
    meet: t.meet || null,
  };
}

// =======================================================================
// Endpoints de la agenda
// =======================================================================

// -------------------------------------------------------
// iniciarAgenda: la puerta suelta de /consultas/agenda/, para una segunda
// sesion o para alguien de quien ya tenemos la carta. Solo pide nombre,
// mail y telefono.
//
// El captcha va desde el primer envio, al reves que en el formulario de
// consultas: ahi hay una planilla y un mail de por medio, aca se puede
// llenar la agenda de Seba de turnos falsos, que es mucho mas caro de
// desarmar.
// -------------------------------------------------------
exports.iniciarAgenda = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  const loQuePidio = () => ({
    nombre: sanitizeTexto(req.body?.nombre, 200),
    email: sanitizeTexto(req.body?.email, 200).toLowerCase(),
    telefono: sanitizeTexto(req.body?.telefono, 50),
    modalidad: sanitizeTexto(req.body?.modalidad, 20),
  });
  const aQuien = () => ({ email: loQuePidio().email, nombre: loQuePidio().nombre });

  if (!(await checkRateLimit('iniciarAgenda', req, 8))) {
    await custodiar({
      endpoint: 'iniciarAgenda', motivo: 'rate_limit', gravedad: 'normal',
      datos: loQuePidio(), contacto: aQuien(), req,
    });
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  if (!process.env.AGENDA_SECRET) {
    functions.logger.error('Falta AGENDA_SECRET: la agenda no puede emitir tokens.');
    await custodiar({
      endpoint: 'iniciarAgenda', motivo: 'falta_agenda_secret', gravedad: 'grave',
      datos: loQuePidio(), contacto: aQuien(), req,
    });
    return res.status(503).json({ error: 'no_configurado' });
  }

  // El rechazo se mantiene tambien cuando no hay token o el secreto esta mal,
  // al contrario de suscribir: un turno falso en la agenda de Seba es caro de
  // desarmar, y no hay un equivalente al mail de confirmacion. Lo unico que
  // cambio es que una caida de Cloudflare ya no cierra la agenda.
  //
  // Pero aunque se rechace, lo que escribio se guarda — salvo que sea un
  // token forjado, que es un bot y no se custodia.
  const veredictoAgenda = await evaluarTurnstile(sanitizeTexto(req.body?.captchaToken, 2000), req);
  if (veredictoAgenda.estado !== 'ok') {
    if (veredictoAgenda.estado !== 'rechazado') {
      await custodiar({
        endpoint: 'iniciarAgenda',
        motivo: `captcha_${veredictoAgenda.estado}`,
        gravedad: veredictoAgenda.estado === 'sin_config' ? 'grave' : 'normal',
        datos: loQuePidio(), contacto: aQuien(), req,
      });
    }
    return res.status(400).json({ error: 'captcha_requerido' });
  }

  const nombre = sanitizeTexto(req.body?.nombre, 200);
  const email = sanitizeTexto(req.body?.email, 200).toLowerCase();
  const telefono = sanitizeTexto(req.body?.telefono, 50);
  const modalidad = sanitizeTexto(req.body?.modalidad, 20);

  if (!nombre || !telefono) return res.status(400).json({ error: 'faltan_datos' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'email_invalido' });
  if (!['Presencial', 'Online'].includes(modalidad)) return res.status(400).json({ error: 'modalidad_invalida' });

  try {
    // Que clase de encuentro viene a agendar, y de ahi en adelante lo decide
    // el pedido: `disponibilidad` y `reservarParaPedido` leen `pedido.tipo`,
    // asi que con esto puesto la persona ve los horarios de las sesiones y
    // reserva una sesion.
    //
    // Sin tipo sigue siendo la consulta de dos horas, que es lo que
    // significaba un pedido sin tipo y lo que ofrece /consultas/.
    const tipo = motor.TIPOS_POR_DEFECTO[sanitizeTexto(req.body?.tipo, 20)]
      ? sanitizeTexto(req.body?.tipo, 20)
      : null;

    const ref = await _db.collection('agenda_pedidos').add({
      origen: 'directo',
      nombre, email, telefono, modalidad,
      tipo,
      formId: null,
      filaPlanilla: null,
      turnoId: null,
      creado: new Date().toISOString(),
    });
    functions.logger.info('Pedido de agenda directo', { pedidoId: ref.id, tipo });
    return res.status(200).json({ ok: true, p: ref.id, t: tokenDeAgenda(ref.id), nombre });
  } catch (error) {
    functions.logger.error('Error en iniciarAgenda:', error.message);
    await custodiar({
      endpoint: 'iniciarAgenda', motivo: 'no_se_pudo_crear_el_pedido', gravedad: 'grave',
      datos: { nombre, email, telefono, modalidad, error: error.message },
      contacto: { email, nombre }, req,
    });
    return res.status(500).json({ error: 'fallo' });
  }
});

// -------------------------------------------------------
// Los horarios libres de un tramo, acotado y cruzado con el calendario.
//
// Esta aparte porque lo usan dos lugares: la pagina publica y la vista
// previa del panel. Si cada uno calculara sus horarios con su propio
// codigo, la vista previa dejaria de servir para lo unico que sirve, que es
// ver lo que ve la gente.
// -------------------------------------------------------
async function slotsVisibles(config, desdePedido, hastaPedido, tipo, modo = MODO_PUBLICADO) {
  const hoy = diaLocal(Date.now());
  let desde = fechaValida(desdePedido) && desdePedido > hoy ? desdePedido : hoy;
  let hasta = fechaValida(hastaPedido) ? hastaPedido : sumarDias(desde, 45);
  const tope = diaLocal(Date.now() + (config.ventanaDias || 60) * 86400000);
  if (hasta > tope) hasta = tope;
  // Un tramo de a lo sumo 70 dias por pedido: es la unica cota contra una
  // consulta que haga a Calendar recorrer anios.
  if (hasta > sumarDias(desde, 70)) hasta = sumarDias(desde, 70);
  if (hasta < desde) return { desde, hasta, slots: [] };

  const deTurnos = {};
  const [ocupados, bloqueos, excepcionales, series] = await Promise.all([
    ocupacionEntre(msDeHoraLocal(desde, '00:00'), msDeHoraLocal(hasta, '23:59'), deTurnos),
    leerBloqueos(modo),
    leerExcepcionales(modo),
    leerSeriesVigentes(),
  ]);
  const horarios = motor.horariosDe({
    config, tipo, desde, hasta, bloqueos, excepcionales, ocupados,
    series, reservas: soloReservas(ocupados), materializadas: deTurnos.materializadas,
    liberadas: deTurnos.liberadas,
  });
  // Las listas viajan juntas: los regulares libres, los excepcionales (que la
  // pagina muestra aparte y solo si hacen falta) y los tramos que este tipo no
  // puede usar, para pintarlos en gris con su motivo en lugar de que
  // desaparezcan sin explicacion.
  //
  // OJO con `horarios.series`: lleva el NOMBRE de cada persona que tiene un
  // encuentro habitual. Es para el panel. Los endpoints publicos
  // (`disponibilidad`, `miDisponibilidad`) copian campo por campo justamente
  // por esto, asi que no hagas un spread de esto en una respuesta publica.
  return { desde, hasta, ...horarios };
}

// -------------------------------------------------------
// disponibilidad: los horarios libres de un tramo, en hora de Argentina.
// La pagina los muestra en la zona horaria de quien mira.
// -------------------------------------------------------
exports.disponibilidad = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('disponibilidad', req, 120))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const pedido = await pedidoDeAgenda(sanitizeTexto(req.query.p, 64), sanitizeTexto(req.query.t, 64));
  if (!pedido) return res.status(403).json({ error: 'token_invalido' });

  // La vista previa del panel mira el borrador; todos los demas, lo
  // publicado. Es lo que convierte la vista previa en un lugar donde probar:
  // sin esto seria una ventana a lo que ya esta en vivo, que es justamente lo
  // que uno no quiere tocar para probar.
  const modo = pedido.origen === 'previsualizacion' ? MODO_BORRADOR : MODO_PUBLICADO;

  try {
    // Independientes entre si: dos lecturas de Firestore que no se esperan.
    const [config, turno] = await Promise.all([
      leerConfigAgenda(modo),
      turnoDelPedido(pedido),
    ]);

    // Lo que dura el turno sale del tipo del pedido, no de la raiz de la
    // configuracion. Para un pedido sin tipo son los mismos numeros de antes.
    const t = tipoDe(config, pedido.tipo);

    const respuesta = {
      ok: true,
      nombre: pedido.nombre || '',
      modalidad: pedido.modalidad || '',
      // El pedido fijo que usa el panel para mirar la pagina por dentro. La
      // pagina lo necesita saber para apagar el boton de confirmar y para no
      // mandar eventos a Analytics cada vez que Seba abre el panel.
      previsualizacion: pedido.origen === 'previsualizacion',
      zona: AGENDA_ZONA,
      tipo: t.id,
      tipoNombre: t.nombre,
      duracionMin: t.duracionMin,
      ventanaDias: config.ventanaDias,
      anticipacionHoras: t.anticipacionHoras,
      turno,
      slots: [],
      excepcionales: [],
      bloqueados: [],
    };

    if (config.pausado) {
      respuesta.pausado = true;
      return res.status(200).json(respuesta);
    }

    const visibles = await slotsVisibles(
      config,
      sanitizeTexto(req.query.desde, 10),
      sanitizeTexto(req.query.hasta, 10),
      pedido.tipo,
      modo
    );
    respuesta.desde = visibles.desde;
    respuesta.hasta = visibles.hasta;
    respuesta.slots = visibles.slots;
    respuesta.excepcionales = visibles.excepcionales;
    respuesta.bloqueados = visibles.bloqueados;
    return res.status(200).json(respuesta);

  } catch (error) {
    if (error.message === 'calendar_no_disponible') {
      return res.status(503).json({ error: 'calendar_no_disponible' });
    }
    functions.logger.error('Error en disponibilidad:', error.message);
    return res.status(500).json({ error: 'fallo' });
  }
});

// -------------------------------------------------------
// reservarTurno: fija el horario. Si el pedido ya tenia uno, lo libera
// primero: ese es el camino de "cambiar la fecha".
// -------------------------------------------------------
exports.reservarTurno = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('reservarTurno', req, 15))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const pedidoId = sanitizeTexto(req.body?.p, 64);
  const pedido = await pedidoDeAgenda(pedidoId, sanitizeTexto(req.body?.t, 64));
  if (!pedido) return res.status(403).json({ error: 'token_invalido' });

  // Desde la vista previa del panel no se reserva: es para mirar. Si no, un
  // clic de Seba probando la pantalla le mete un turno en el calendario.
  if (pedido.origen === 'previsualizacion') {
    return res.status(403).json({ error: 'es_previsualizacion' });
  }

  const inicioTexto = sanitizeTexto(req.body?.inicio, 40);
  const inicioMs = Date.parse(inicioTexto);
  if (!Number.isFinite(inicioMs)) return res.status(400).json({ error: 'horario_invalido' });
  try {
    const r = await reservarParaPedido(pedido, pedidoId, inicioMs, 'persona');
    if (r.error) return res.status(r.status).json({ error: r.error });
    return res.status(200).json({ ok: true, turno: r.turno });


  } catch (error) {
    if (error.message === 'calendar_no_disponible') {
      return res.status(503).json({ error: 'calendar_no_disponible' });
    }
    functions.logger.error('Error en reservarTurno:', error.message);
    return res.status(500).json({ error: 'fallo' });
  }
});

// -------------------------------------------------------
// cancelarTurno: libera el horario y borra el evento.
// -------------------------------------------------------
exports.cancelarTurno = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('cancelarTurno', req, 15))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const pedidoId = sanitizeTexto(req.body?.p, 64);
  const pedido = await pedidoDeAgenda(pedidoId, sanitizeTexto(req.body?.t, 64));
  if (!pedido) return res.status(403).json({ error: 'token_invalido' });

  if (pedido.origen === 'previsualizacion') {
    return res.status(403).json({ error: 'es_previsualizacion' });
  }

  try {
    // Idempotente: cancelar algo que ya no esta contesta ok igual.
    if (!pedido.turnoId) return res.status(200).json({ ok: true });

    const ref = _db.collection('agenda_turnos').doc(pedido.turnoId);
    const snap = await ref.get();
    if (snap.exists && snap.data().estado === 'reservado') {
      const inicioMs = snap.data().inicio.toMillis();
      await borrarEventoDeTurno(snap.data().eventId);
      await ref.set({ estado: 'cancelado', cancelado: new Date().toISOString(), canceladoPor: 'persona' }, { merge: true });
      try {
        await avisarTurnoCancelado(pedido, pedidoId, inicioMs, 'persona');
      } catch (e) {
        functions.logger.error('No se pudo avisar la cancelacion', e.message);
      }
    }
    await _db.collection('agenda_pedidos').doc(pedidoId).set({ turnoId: null }, { merge: true });

    functions.logger.info('Turno cancelado por la persona', { pedidoId });
    return res.status(200).json({ ok: true });

  } catch (error) {
    functions.logger.error('Error en cancelarTurno:', error.message);
    return res.status(500).json({ error: 'fallo' });
  }
});

// El aire que se le exige a una reserva segun quien la hace.
//
// El publico respeta el aire del tipo. El admin no: si Seba decide meter algo
// pegado a otra cosa, es porque quiere.
//
// Y un encuentro habitual tampoco, que es lo que al principio estaba mal. El
// razonamiento era que un turno automatico no deberia comerse el aire en
// silencio, y suena bien hasta que se mira la agenda de verdad: Moises los
// jueves de 10 a 11 y Andrea de 11 a 12:15, pegados, desde anios. Con 15
// minutos de aire exigidos, materializar a Andrea chocaba contra el espacio
// de Moises y sus cuatro encuentros quedaban sin tomar -- despues de haber
// cortado su repeticion en el calendario, asi que se quedaba sin nada.
//
// El aire sigue valiendo donde importa, que es al OFRECER: horariosDe no le
// muestra a nadie un horario a menos de 15 minutos de un encuentro. Lo que no
// puede hacer es discutirle a Seba un horario que el ya fijo.
//
// Esta aparte porque lo usan dos comprobaciones que tienen que estar de
// acuerdo: la de antes de la transaccion y la de adentro.
function bufferDe(tipo, quien) {
  if (quien === 'admin' || quien === 'serie') return 0;
  return (tipo.bufferMin || 0) * 60000;
}

// -------------------------------------------------------
// El corazon de la reserva: toma un horario y lo deja tomado.
//
// Trabaja sobre un "sujeto", que es quien se queda con el turno:
//
//   { nombre, email, telefono, modalidad,
//     tipo,           'una-hora' | 'dos-horas' | nada (= dos horas)
//     pedidoId,       si viene del formulario o de la agenda suelta
//     serieId,        si es un encuentro de una serie quincenal
//     ocurrencia,     que encuentro de la serie es (su fecha quincenal)
//     turnoAnterior,  el turno que se suelta recien si esto sale bien
//     enlacePersonal} la URL con la que esa persona administra su turno
//
// Antes esto tomaba un pedido de agenda_pedidos, que modela "una persona con
// UN turno". Una serie quincenal tiene cuatro turnos vivos a la vez, asi que
// el pedido dejo de alcanzar como sujeto. Lo que no se duplico es esto: la
// transaccion que evita dos reservas solapadas es la pieza mas delicada de
// la agenda y tiene que haber una sola.
//
// Devuelve { turno, turnoId, finMs, meet } si salio, o { error, status } con
// un motivo nominal. Nunca tira por un fallo del calendario: el turno ya
// existe y la persona ya lo vio confirmado, asi que eso se loguea y se avisa.
// -------------------------------------------------------
async function reservarHorario(sujeto, inicioMs, quien) {
  const dia = diaLocal(inicioMs);

  // Las cuatro son independientes: tres lecturas de Firestore y la ocupacion,
  // que es Google Calendar y es la lenta. Antes la config se esperaba sola y
  // recien despues salian las otras, asi que se sumaban. Salen todas juntas y
  // se paga la mas lenta.
  const promesaConfig = leerConfigAgenda();
  const promesaBloqueos = leerBloqueos();
  const promesaExcepcionales = leerExcepcionales();
  const promesaSeries = leerSeriesVigentes();
  const deTurnos = {};
  const promesaOcupacion = ocupacionEntre(msDeHoraLocal(dia, '00:00'), msDeHoraLocal(dia, '23:59'), deTurnos);

  const config = await promesaConfig;

  // Quien reserva define que controles se le aplican. Son tres:
  //
  //   'persona'  el publico. Pasa por todo: franjas, grilla, anticipacion,
  //              pausa y aire. Es lo unico que se ofrece en una pantalla.
  //   'admin'    Seba desde el panel. Solo se le controla que no se pise
  //              con algo: las franjas y la anticipacion son sugerencias
  //              para el publico, no para el.
  //   'serie'    un encuentro quincenal que se materializa solo. Tampoco
  //              pasa por la grilla, y la razon es que el horario habitual
  //              lo fijo Seba: con la cadencia de 75 minutos, un
  //              sesion que el puso a las 16:00 no cae en la grilla
  //              (que da 16:15) y no se podria tomar ni una sola de sus
  //              fechas. Pero si respeta el aire, que es lo que un turno
  //              automatico no deberia comerse en silencio.
  const porLaGrilla = quien !== 'admin' && quien !== 'serie';

  // Superponer es una decision de Seba y solo de Seba: se revalida contra
  // `quien` y no se confia en el cuerpo del pedido. Lo unico que agrega es
  // saltear la comprobacion de solapamiento -- el admin ya no pasaba por las
  // franjas, la grilla, la anticipacion ni la pausa --, y el panel lo pide
  // con una confirmacion a la vista, nunca en silencio.
  const superponer = quien === 'admin' && sujeto.superponer === true;

  if (config.pausado && porLaGrilla) {
    // Las otras ya salieron: si se vuelve sin esperarlas, un rechazo suyo
    // queda sin atender y Node lo levanta como unhandledRejection.
    promesaBloqueos.catch(() => {});
    promesaExcepcionales.catch(() => {});
    promesaSeries.catch(() => {});
    promesaOcupacion.catch(() => {});
    return { error: 'agenda_pausada', status: 409 };
  }

  // La duracion, la grilla, el aire y la anticipacion salen del tipo. Un
  // sujeto sin tipo es una consulta de dos horas con los valores de siempre:
  // es lo unico que existia antes de que hubiera tipos.
  const t = tipoDe(config, sujeto.tipo);
  // La duracion la puede fijar el sujeto, y entonces manda sobre la del tipo.
  // Lo usan los encuentros habituales, que duran lo que duran (55, 60, 75,
  // 120) y no lo que diga un tipo. Acotada a lo mismo que acota la
  // configuracion: nadie puede pedir un turno de dos dias.
  const duracionPedida = Math.round(Number(sujeto.duracionMin));
  const duracionMin = Number.isFinite(duracionPedida) && duracionPedida >= 15 && duracionPedida <= MAX_TURNO_MIN
    ? duracionPedida
    : t.duracionMin;
  const turnoAnterior = sujeto.turnoAnterior || null;
  const [bloqueos, excepcionales, series, ocupadosCrudos] = await Promise.all([
    promesaBloqueos, promesaExcepcionales, promesaSeries, promesaOcupacion,
  ]);

  // El espacio habitual de quien reserva no puede estorbarle a su propio
  // encuentro. Se excluye UNA ocurrencia, no la serie entera: si se excluyera
  // la serie, alguien podria mover el encuentro del 10 encima de su propio
  // horario del 24 y el trabajo diario lo reportaria despues como conflicto.
  const excluirSerie = sujeto.serieId
    ? { serieId: sujeto.serieId, ocurrencia: sujeto.ocurrencia || diaLocal(inicioMs) }
    : null;
  const ocupados = ocupadosCrudos
    // Al reprogramar, el turno que la persona ya tenia no se cuenta como
    // ocupado: si no, no podria mover la sesion dos horas.
    //
    // Se compara contra el id que trae el intervalo, no contra uno derivado
    // del horario: dos turnos pueden empezar en el mismo instante (los que el
    // panel crea superpuestos), y un id calculado los matchearia a los dos,
    // sacando de la ocupacion uno que nadie solto.
    .filter(([, , id]) => !(turnoAnterior && id === turnoAnterior));

  if (porLaGrilla) {
    // El horario tiene que ser uno de los que la pagina podia ofrecer: no
    // alcanza con que este libre, tambien tiene que caer en una franja, en
    // la grilla y despues de la anticipacion minima.
    //
    // Los excepcionales cuentan como legales: son horarios que Seba abrio a
    // mano y la pagina los ofrece, aparte pero los ofrece. Lo que no pueden
    // hacer es volverse el horario habitual de nadie, y eso se decide en la
    // evaluacion quincenal, no aca.
    const horarios = motor.horariosDe({
      config, tipo: sujeto.tipo, desde: dia, hasta: dia,
      bloqueos, excepcionales, ocupados,
      series, excluirSerie, reservas: soloReservas(ocupados),
      materializadas: deTurnos.materializadas,
      // Lo que se revalida tiene que ser exactamente lo que se ofrecio: sin
      // esto, el espacio liberado que la pagina muestra se rechazaria al
      // confirmar.
      liberadas: deTurnos.liberadas,
    });
    const legales = [...horarios.slots, ...horarios.excepcionales];
    if (!legales.includes(isoLocal(inicioMs))) return { error: 'slot_ocupado', status: 409 };
  } else {
    // Admin y series no pasan por la grilla, pero el espacio habitual de otra
    // persona si los frena: un encuentro que todavia no se materializo es
    // ocupacion igual, y pisarlo en silencio seria sacarle el horario a
    // alguien que lo tiene desde anios.
    const conSeries = [
      ...ocupados,
      ...motor.tramosDeSeries(dia, series, config, excluirSerie, deTurnos.materializadas, deTurnos.liberadas)
        .map(s => [s.inicio, s.fin]),
    ];
    if (!superponer && chocaCon(inicioMs, inicioMs + duracionMin * 60000, conSeries, bufferDe(t, quien))) {
      return { error: 'slot_ocupado', status: 409 };
    }
  }

  const finMs = inicioMs + duracionMin * 60000;

  // Aca esta la carrera: dos personas con el mismo horario abierto. El id
  // del documento sale del horario, asi que los dos escriben el mismo.
  //
  // Antes esto era un create(), que falla si el documento existe. El
  // problema es que un turno cancelado deja su documento: el horario volvia
  // a ofrecerse (ocupacionEntre saltea los cancelados) pero nadie podia
  // reservarlo nunca mas, porque el create() chocaba con el cadaver. Con la
  // transaccion se puede pisar un cancelado y se sigue perdiendo la carrera
  // contra uno reservado, que es lo que importa.
  //
  // Pero el id del documento protege del MISMO horario, no de dos horarios
  // que se SOLAPAN. Con turnos de 120 minutos y una grilla de 30, dos
  // pedidos simultaneos a las 10:00 y a las 10:30 escriben documentos
  // distintos: los dos pasaban la transaccion y quedaba un solapamiento de
  // hora y media. Hacia falta que cayeran en la misma fraccion de segundo,
  // asi que con el volumen de hoy practicamente no pasaba; con turnos de una
  // hora y de dos conviviendo en la misma coleccion, deja de ser improbable.
  //
  // Por eso el solapamiento se vuelve a comprobar ADENTRO de la transaccion.
  // La comprobacion de mas arriba sigue haciendo falta, y no es la misma: esa
  // mira el calendario de Seba, las franjas y la anticipacion. Esta mira solo
  // los turnos del sitio, que es lo unico que pudo haber cambiado en el
  // milisegundo que paso.
  //
  // Y el candado tiene su excepcion, que es la unica: cuando Seba pide
  // superponer a proposito, dos turnos COMPARTEN el instante de arranque y
  // entonces no pueden compartir el documento. Ahi -- y solo ahi -- el id
  // lleva un sufijo. Fuera de ese caso el id es el horario pelado, porque es
  // lo que hace que dos personas que aprietan el mismo horario a la vez
  // choquen en el mismo documento y una pierda.
  let turnoId = idDeTurno(inicioMs);
  let ref = _db.collection('agenda_turnos').doc(turnoId);

  // Un turno que arranca antes que este puede solaparlo igual, asi que la
  // consulta empieza el maximo que puede durar uno antes del inicio pedido.
  // Es un rango sobre un solo campo: no pide indice compuesto, y por eso el
  // estado se filtra en memoria y no en la consulta.
  const vecinos = _db.collection('agenda_turnos')
    .where('inicio', '>=', new Date(inicioMs - MAX_TURNO_MIN * 60000))
    .where('inicio', '<=', new Date(finMs));

  // El mismo aire que uso la comprobacion de arriba.
  const bufferTx = bufferDe(t, quien);

  try {
    await _db.runTransaction(async tx => {
      if (superponer) {
        // El primer id libre de la serie base, base__2, base__3... La busqueda
        // va ADENTRO de la transaccion a proposito: afuera, dos pedidos de
        // superposicion simultaneos elegirian el mismo sufijo y el segundo
        // perderia con un "slot_ocupado" incomprensible.
        const base = idDeTurno(inicioMs);
        let elegido = null;
        for (let n = 1; n <= 5 && !elegido; n++) {
          const candidato = n === 1 ? base : `${base}__${n}`;
          const s = await tx.get(_db.collection('agenda_turnos').doc(candidato));
          if (!s.exists || s.data().estado !== 'reservado') elegido = candidato;
        }
        if (!elegido) throw Object.assign(new Error('demasiados_superpuestos'), { demasiados: true });
        turnoId = elegido;
        ref = _db.collection('agenda_turnos').doc(turnoId);
      } else {
        // Las dos lecturas van juntas: una transaccion admite varias, y en
        // fila se sumarian dos viajes a Firestore adentro del candado.
        const [snap, cerca] = await Promise.all([tx.get(ref), tx.get(vecinos)]);
        if (snap.exists && snap.data().estado === 'reservado') {
          throw Object.assign(new Error('slot_ocupado'), { slotOcupado: true });
        }
        for (const doc of cerca.docs) {
          // El propio horario ya se miro arriba, y el turno que esta persona
          // esta soltando no cuenta: si contara, no podria mover su sesion dos
          // horas.
          if (doc.id === turnoId || doc.id === turnoAnterior) continue;
          const otro = doc.data();
          if (otro.estado !== 'reservado') continue;
          const rango = [[otro.inicio.toMillis(), otro.fin.toMillis()]];
          if (chocaCon(inicioMs, finMs, rango, bufferTx)) {
            throw Object.assign(new Error('slot_ocupado'), { slotOcupado: true });
          }
        }
      }
      tx.set(ref, {
        estado: 'reservado',
        inicio: new Date(inicioMs),
        fin: new Date(finMs),
        // El tipo y la duracion se guardan en el turno, no se vuelven a
        // sacar de la configuracion: el mail, el .ics y el panel los leen
        // mucho despues, y la configuracion puede haber cambiado entre
        // medio. Un turno tiene que saber cuanto dura el.
        tipo: t.id,
        duracionMin,
        serieId: sujeto.serieId || null,
        // De que encuentro de la serie se trata, con la fecha quincenal que
        // le toca por calendario. No es lo mismo que el dia del turno: si la
        // persona mueve el encuentro del 10 de diciembre al 12, el turno
        // cae el 12 y la ocurrencia sigue siendo el 10.
        //
        // Sin esto, extenderSerie no tendria como saber que ese encuentro ya
        // existe y le crearia otro en su horario habitual, dejando a la
        // persona con dos sesiones la misma quincena.
        ocurrencia: sujeto.ocurrencia || null,
        pedidoId: sujeto.pedidoId || null,
        nombre: sujeto.nombre || '',
        email: sujeto.email || '',
        telefono: sujeto.telefono || '',
        modalidad: sujeto.modalidad || '',
        eventId: null,
        creado: new Date().toISOString(),
        // Si se esta pisando un cancelado, que quede el rastro.
        cancelado: null,
        canceladoPor: null,
      });
    });
  } catch (e) {
    if (e.slotOcupado || e.code === 6) return { error: 'slot_ocupado', status: 409 };
    if (e.demasiados) return { error: 'demasiados_superpuestos', status: 409 };
    throw e;
  }

  // Recien ahora se suelta el turno viejo: si algo falla antes, la persona
  // se queda con el que tenia en vez de quedarse sin ninguno.
  if (turnoAnterior && turnoAnterior !== turnoId) {
    const viejo = await _db.collection('agenda_turnos').doc(turnoAnterior).get();
    if (viejo.exists) {
      await borrarEventoDeTurno(viejo.data().eventId);
      await viejo.ref.set({
        estado: 'cancelado',
        cancelado: new Date().toISOString(),
        canceladoPor: 'reprogramacion',
      }, { merge: true });
    }
  }

  let eventId = null;
  let meet = null;
  let conferencia = null;
  // La reunion de su serie, si este encuentro es de una. Es una lectura mas
  // solo en los encuentros habituales, y es lo que hace que todos tengan el
  // mismo link -- tambien el que se acaba de mover de horario, que para
  // Calendar es un evento nuevo.
  if (sujeto.serieId && !sujeto.eventId && !sujeto.conferencia) {
    try {
      const doc = await _db.collection('agenda_series').doc(sujeto.serieId).get();
      if (doc.exists) sujeto = { ...sujeto, conferencia: doc.data().conferencia || null };
    } catch (e) {
      // Sin la reunion guardada se crea una nueva: es peor no tener encuentro.
      functions.logger.warn('No se pudo leer la conferencia de la serie', {
        serieId: sujeto.serieId, error: e.message,
      });
    }
  }
  // Un evento que YA esta en el calendario se adopta en lugar de crear otro.
  // Es lo que usa la importacion de los encuentros que Seba venia anotando a
  // mano: sin esto, traerlos al sistema le duplicaria cada encuentro en el
  // calendario. Un evento adoptado no trae Meet, asi que el encuentro cae al
  // Zoom de siempre.
  if (sujeto.eventId) {
    eventId = sujeto.eventId;
  } else try {
    ({ eventId, meet, conferencia } = await crearEventoDeTurno(sujeto, inicioMs, finMs, turnoId, t.id));
  } catch (e) {
    // El turno vale igual (la persona ya tiene su confirmacion) pero Seba
    // no lo ve en su calendario: hay que avisarle fuerte.
    functions.logger.error('Turno sin evento en Calendar', { turnoId, error: e.message });
    try {
      await mails.encolarMail(_db, {
        motivo: 'turno-sin-calendario',
        para: AVISOS_INSCRIPCION,
        asunto: '⚠️ Turno reservado que NO entró en el calendario',
        html: `<p>Anotalo a mano: ${escapeHtml(textoFechaLarga(inicioMs))} a las ${horaLocal(inicioMs)}, ${escapeHtml(sujeto.nombre || '')} (${escapeHtml(sujeto.email || '')}).</p><p>Error: ${escapeHtml(e.message)}</p>`,
      });
    } catch (_) { /* encolarMail no tira, pero por las dudas */ }
  }

  // Si la reunion de la serie es nueva (se estreno aca, o Google tuvo que dar
  // otra porque la guardada estaba muerta), se guarda para que la reusen todos
  // sus encuentros. Se compara el id y no el objeto: si es la misma que ya
  // tenia, no hay nada que escribir.
  const conferenciaVieja = sujeto.conferencia ? sujeto.conferencia.conferenceId : null;
  const hayQueGuardarla = Boolean(
    sujeto.serieId && conferencia && conferencia.conferenceId !== conferenciaVieja,
  );

  // Documentos distintos: no hay razon para esperar uno y despues el otro.
  // El pedido se actualiza solo si hay pedido: un encuentro de una serie no
  // apunta a ninguno (es el turno el que lleva el serieId).
  await Promise.all([
    _db.collection('agenda_turnos').doc(turnoId).set({ eventId, meet }, { merge: true }),
    ...(sujeto.pedidoId
      ? [_db.collection('agenda_pedidos').doc(sujeto.pedidoId).set({ turnoId }, { merge: true })]
      : []),
    // `extenderSerie` materializa en fila, asi que el primer encuentro graba la
    // reunion y los que siguen ya la encuentran: no hay carrera.
    ...(hayQueGuardarla
      ? [_db.collection('agenda_series').doc(sujeto.serieId).set({ conferencia, meet }, { merge: true })]
      : []),
  ]);

  functions.logger.info('Turno reservado', {
    turnoId, tipo: t.id, pedidoId: sujeto.pedidoId || null, serieId: sujeto.serieId || null, quien,
  });
  return {
    turnoId,
    finMs,
    meet,
    turno: {
      id: turnoId, inicio: isoLocal(inicioMs), fin: isoLocal(finMs),
      tipo: t.id, duracionMin,
      modalidad: sujeto.modalidad || '', meet,
      // Igual que en turnoParaPersona: el Zoom con su passcode lo dice el
      // servidor, y solo a quien acaba de reservar con un token valido.
      zoom: (sujeto.modalidad === 'Presencial' || meet)
        ? null
        : { url: AGENDA_ZOOM, id: AGENDA_ZOOM_ID, pass: AGENDA_ZOOM_PASS },
    },
  };
}

// -------------------------------------------------------
// La reserva de un pedido: la de siempre, la del formulario de consultas y
// de /consultas/agenda/.
//
// Lo que le suma a reservarHorario es lo que solo tiene sentido para un
// pedido: la fila de la planilla y el mail de confirmacion con su .ics.
// -------------------------------------------------------
async function reservarParaPedido(pedido, pedidoId, inicioMs, quien) {
  const r = await reservarHorario({
    nombre: pedido.nombre,
    email: pedido.email,
    telefono: pedido.telefono,
    modalidad: pedido.modalidad,
    tipo: pedido.tipo,
    pedidoId,
    serieId: pedido.serieId || null,
    turnoAnterior: pedido.turnoId || null,
    enlacePersonal: urlDeAgenda(pedidoId),
    // Solo lo honra el camino del admin, y reservarHorario lo revalida
    // contra `quien`: un pedido del publico que lo traiga no hace nada.
    superponer: pedido.superponer === true,
  }, inicioMs, quien);
  if (r.error) return r;

  // La planilla se encola. Era lo ultimo que quedaba en fila antes de
  // contestar y es el gasto mas grande de reservarTurno despues del evento en
  // Calendar: hasta cuatro viajes a la API de Sheets para escribir el dia y
  // la hora en una fila que lee Seba. Lo hace el trigger escribirFilaPlanilla,
  // que ademas sabe esperar si la fila del formulario todavia no llego.
  //
  // El evento en Calendar, en cambio, se queda en linea a proposito: si el
  // turno no entra en el calendario, el turno no existe, y eso la persona lo
  // tiene que saber antes de ver "listo".
  try {
    await Promise.all([
      encolarFilaPlanilla({ tipo: 'sesion', pedidoId, inicioMs }),
      avisarTurnoReservado(pedido, pedidoId, inicioMs, r.finMs, r.turnoId, r.meet),
    ]);
  } catch (e) {
    functions.logger.error('No se pudo avisar del turno', e.message);
  }

  return { turno: r.turno };
}

// =======================================================================
// EL ESPACIO PERSONAL
//
// Donde cada persona ve su proximo encuentro y lo mueve. Lo usan los
// participantes de las sesiones quincenales, que cambian de horario
// seguido, y sirve igual para una consulta de dos horas.
//
// Se entra de tres maneras y las tres terminan en el mismo lugar
// (identificarPersona):
//
//   1. Con la cuenta de la escuela, que ya existe. No se arma un sistema de
//      usuarios paralelo: el mail del ID token es la identidad.
//   2. Con un enlace privado que llega por mail, sin contrasena, para quien
//      no se maneja con eso. Token aleatorio, hash guardado, revocable.
//   3. Con el enlace viejo de ?p=&t=, que sigue andando porque ya esta en
//      los mails de la gente y en los eventos del calendario.
//
// Y una cuarta, que no pasa por aca: Seba haciendolo desde su panel.
// =======================================================================

// -------------------------------------------------------
// Los enlaces de acceso
//
// El HMAC de tokenDeAgenda no se puede revocar: es deterministico, asi que
// el mismo pedido da siempre el mismo token y la unica forma de invalidarlo
// seria rotar AGENDA_SECRET, que invalida de golpe todos los enlaces ya
// enviados. Estos son al revés: aleatorios, de a uno.
//
// Del token no se guarda el token, se guarda su sha256, y encima como id
// del documento. Dos consecuencias buenas: una filtracion de la base de
// datos no entrega ningun enlace usable, y buscar uno es un get directo en
// lugar de recorrer una coleccion.
// -------------------------------------------------------
const DIAS_ACCESO_SERIE = 365;
const DIAS_ACCESO_PEDIDO = 180;

function hashDeAcceso(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function urlDeMiAgenda(token) {
  return `https://sebabru.com/consultas/mi-agenda/?a=${encodeURIComponent(token)}`;
}

// Devuelve el token en claro, que es la unica vez que existe: de aca va
// derecho al mail y no queda guardado en ningun lado.
async function crearAcceso({ email, nombre, serieId = null, pedidoId = null, dias = null }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const vence = new Date(Date.now() + (dias || (serieId ? DIAS_ACCESO_SERIE : DIAS_ACCESO_PEDIDO)) * 86400000);
  await _db.collection('agenda_accesos').doc(hashDeAcceso(token)).set({
    email: String(email || '').toLowerCase().trim(),
    nombre: nombre || '',
    serieId, pedidoId,
    creado: new Date().toISOString(),
    vence: vence.toISOString(),
    revocado: false,
    usos: 0,
  });
  return { token, url: urlDeMiAgenda(token), vence: vence.toISOString() };
}

async function leerAcceso(token) {
  if (!token || String(token).length < 20) return null;
  const snap = await _db.collection('agenda_accesos').doc(hashDeAcceso(token)).get();
  if (!snap.exists) return null;
  const a = snap.data();
  if (a.revocado) return null;
  if (a.vence && a.vence < new Date().toISOString()) return null;
  return { hash: snap.id, ...a };
}

// -------------------------------------------------------
// identificarPersona: de una peticion a un sujeto, por cualquiera de los
// tres caminos. Devuelve null si ninguno cierra.
//
// El orden no es casual: primero la sesion de la escuela, que es la
// identidad mas fuerte, y despues los enlaces. Asi, quien entro con su
// cuenta no queda atado a lo que diga un enlace viejo que tenga pegado en
// la barra de direcciones.
// -------------------------------------------------------
async function identificarPersona(req) {
  const cabecera = req.headers.authorization || '';
  if (cabecera.startsWith('Bearer ')) {
    try {
      const token = await admin.auth().verifyIdToken(cabecera.replace('Bearer ', ''));
      const email = (token.email || '').toLowerCase().trim();
      if (email) {
        return { via: 'escuela', email, nombre: token.name || '', serieId: null, pedidoId: null };
      }
    } catch (_) { /* token vencido o invalido: se prueban los otros caminos */ }
  }

  const enlace = sanitizeTexto(req.query?.a || req.body?.a, 200);
  if (enlace) {
    const acceso = await leerAcceso(enlace);
    if (acceso) {
      // Cuantas veces se uso: no es seguridad, es lo que deja ver desde el
      // panel si a alguien el enlace nunca le llego.
      _db.collection('agenda_accesos').doc(acceso.hash)
        .set({ usos: (acceso.usos || 0) + 1, ultimoUso: new Date().toISOString() }, { merge: true })
        .catch(() => {});
      return {
        via: 'enlace', email: acceso.email, nombre: acceso.nombre || '',
        serieId: acceso.serieId || null, pedidoId: acceso.pedidoId || null,
      };
    }
  }

  const pedidoId = sanitizeTexto(req.query?.p || req.body?.p, 64);
  const firma = sanitizeTexto(req.query?.t || req.body?.t, 64);
  if (pedidoId && tokenDeAgendaValido(pedidoId, firma)) {
    const snap = await _db.collection('agenda_pedidos').doc(pedidoId).get();
    if (snap.exists && snap.data().origen !== 'previsualizacion') {
      const p = snap.data();
      return {
        via: 'pedido', email: (p.email || '').toLowerCase().trim(), nombre: p.nombre || '',
        serieId: p.serieId || null, pedidoId,
      };
    }
  }

  return null;
}

// -------------------------------------------------------
// Las series y los turnos de una persona
// -------------------------------------------------------
async function seriesDePersona(persona) {
  // Con un enlace de serie, esa y nada mas: el enlace es el alcance. Con la
  // cuenta de la escuela, todas las de ese mail.
  if (persona.serieId) {
    const snap = await _db.collection('agenda_series').doc(persona.serieId).get();
    return snap.exists ? [{ id: snap.id, ...snap.data() }] : [];
  }
  if (!persona.email) return [];
  const snap = await _db.collection('agenda_series').where('email', '==', persona.email).get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// -------------------------------------------------------
// Una nota sobre las consultas a agenda_turnos de aca en adelante
//
// Ninguna combina una igualdad (email, serieId) con el rango de `inicio`, y
// no es por gusto: esa combinacion pide un indice compuesto, que es un paso
// de deploy aparte. El 22/11/2026 la pestana de las sesiones entera
// contestaba 500 por eso, y la unica pista era un FAILED_PRECONDITION en los
// logs.
//
// A este volumen -- quince personas, 26 encuentros al ano cada una -- la
// alternativa no cuesta nada: se consulta por UN campo, que Firestore indexa
// solo, y el resto se filtra en memoria. Si alguna vez esto crece de verdad,
// ahi si conviene el indice, declarado en un firestore.indexes.json y
// deployado antes que el codigo que lo usa.
// -------------------------------------------------------

// Si un turno es de esta persona. Se pregunta en los dos lugares que miran
// turnos ajenos -- la lista del enlace y el turno que se quiere mover -- y
// tiene que ser la MISMA respuesta en los dos: si la lista muestra algo que el
// cambio no acepta, el boton da error; si el cambio acepta algo que la lista
// no muestra, se puede mover un encuentro ajeno a ciegas.
//
// El mail solo no alcanza, y ahi estaba el agujero. Un turno que pertenece a
// OTRA serie no es suyo aunque comparta la direccion: con dos personas
// anotadas con el mismo mail -- que es lo que pasa con las series cargadas a
// mano para probar -- el enlace de una mostraba "tu proximo encuentro" con el
// horario de la otra, y `miCambio` la dejaba moverlo. Un turno SIN serie
// (una consulta suelta que compro) si es suyo por mail: es como alguien que
// viene cada quince dias y ademas saco una consulta ve las dos cosas juntas.
function esTurnoDe(t, persona, idsDeSusSeries) {
  if (t.serieId) return idsDeSusSeries.has(t.serieId);
  if (persona.pedidoId && t.pedidoId === persona.pedidoId) return true;
  return Boolean(persona.email) && (t.email || '').toLowerCase().trim() === persona.email;
}

// Los turnos vigentes de una persona, de aca en adelante. Se mira por mail y
// no por pedido: alguien que tuvo una consulta y ademas esta en el
// sesiones quincenales tiene que ver las dos cosas en un solo lugar.
async function turnosDePersona(persona, series) {
  // Un encuentro se va de la pantalla cuando TERMINA, no cuando empieza:
  // mientras esta pasando, el enlace es donde esta el Meet. Apenas termina,
  // el lugar lo toma el siguiente, que es lo que esa persona viene a ver.
  //
  // Antes el corte eran dos horas despues del comienzo, asi que el encuentro
  // de la manana seguia ocupando el lugar del proximo media tarde.
  const ahoraMs = Date.now();
  const porId = new Map();
  const idsDeSusSeries = new Set(series.map(s => s.id));

  const guardar = snap => {
    for (const d of snap.docs) {
      const t = d.data();
      if (t.estado !== 'reservado') continue;
      if (t.fin.toMillis() < ahoraMs) continue;
      // La consulta por mail trae los turnos de cualquier serie que tenga esa
      // direccion escrita, tambien las que no son de esta persona.
      if (!esTurnoDe(t, persona, idsDeSusSeries)) continue;
      porId.set(d.id, { id: d.id, ...t });
    }
  };

  // Las de las series van en paralelo con la del mail: son independientes
  // entre si y cada una es un viaje a Firestore.
  const consultas = [];
  if (persona.email) {
    consultas.push(_db.collection('agenda_turnos').where('email', '==', persona.email).get());
  }
  // Los de sus series, que pueden no tener el mail escrito igual (una serie
  // cargada a mano desde el panel, por ejemplo).
  for (const serie of series) {
    consultas.push(_db.collection('agenda_turnos').where('serieId', '==', serie.id).get());
  }

  for (const snap of await Promise.all(consultas)) guardar(snap);

  return [...porId.values()].sort((a, b) => a.inicio.toMillis() - b.inicio.toMillis());
}

// Como se ve un turno desde el espacio personal. Lo que no esta aca no se
// manda: de otra persona no se sabe nada, ni el nombre ni el mail.
function turnoParaPersona(turno, config) {
  const t = tipoDe(config, turno.tipo);
  const inicioMs = turno.inicio.toMillis();
  return {
    id: turno.id,
    inicio: isoLocal(inicioMs),
    fin: isoLocal(turno.fin.toMillis()),
    tipo: t.id,
    tipoNombre: t.nombre,
    duracionMin: turno.duracionMin || t.duracionMin,
    modalidad: turno.modalidad || '',
    meet: turno.meet || null,
    // Donde es el encuentro lo dice el servidor, no la pagina. El Zoom fijo
    // lleva passcode, y hasta la auditoria del 28/11/2026 estaba escrito
    // dentro de mi-agenda.js, que lo sirve Hosting a cualquiera sin sesion:
    // el ID de la sala y su clave se bajaban con un curl. Ahora viaja aca,
    // adentro de la respuesta de miAgenda, que pide token del enlace o ID
    // token, y solo cuando este turno de verdad es por Zoom.
    zoom: (turno.modalidad === 'Presencial' || turno.meet)
      ? null
      : { url: AGENDA_ZOOM, id: AGENDA_ZOOM_ID, pass: AGENDA_ZOOM_PASS },
    deSerie: Boolean(turno.serieId),
    // Si se puede mover solo, y hasta cuando. El servidor lo vuelve a
    // comprobar al recibir el cambio: esto es para no ofrecer un boton que
    // va a dar error.
    puedeCambiar: motor.puedeCambiar(inicioMs, t),
    anticipacionCambioHoras: t.anticipacionCambioHoras,
  };
}

// -------------------------------------------------------
// Materializar una serie: dejar tomados sus encuentros
//
// Los encuentros quincenales no se proyectan, existen: son turnos de verdad
// en agenda_turnos, con su evento en el calendario. Es lo unico que hace que
// el horario de cada participante este efectivamente ocupado y que se pueda
// contestar "el jueves 10 a las 16 esta libre?" sin adivinar.
//
// Llegan hasta ventanaSeriesDias (60), que es mas lejos que la ventana en la
// que el publico puede reservar (21). Por eso hay un trabajo diario: a
// medida que la ventana avanza, aparecen fechas nuevas que hay que tomar.
//
// Si una fecha nueva aparece ocupada, no se pisa nada: se anota el conflicto
// en la serie y se avisa. Un encuentro quincenal no vale lo suficiente para
// pasar por encima de algo que ya estaba.
// -------------------------------------------------------
async function extenderSerie(serie, config) {
  if (!serie || serie.estado === 'pausada') return { creados: [], conflictos: [] };
  // Una serie importada todavia tiene su repeticion vieja viva en el
  // calendario de Seba: materializarla le dejaria cada encuentro dos veces.
  // Su horario ya esta protegido por regla, asi que no hay apuro: se
  // materializa al adoptarla, que es cuando se corta la repeticion.
  if (serie.recurrenciaExterna) return { creados: [], conflictos: [] };
  const conf = config || await leerConfigAgenda();

  const hoy = diaLocal(Date.now());
  const hasta = diaLocal(Date.now() + (conf.ventanaSeriesDias || 60) * 86400000);
  const fechas = motor.fechasDeSerie(serie, hoy, hasta);

  // Que encuentros ya tiene, por ocurrencia y no por dia: uno movido a otra
  // fecha sigue siendo el encuentro de su quincena.
  const existentes = await _db.collection('agenda_turnos')
    .where('serieId', '==', serie.id)
    .get();
  const ayer = Date.now() - 86400000;
  const yaHay = new Set(
    existentes.docs
      .map(d => d.data())
      .filter(t => t.estado === 'reservado' && t.inicio.toMillis() >= ayer)
      .map(t => t.ocurrencia)
      .filter(Boolean)
  );

  const creados = [];
  const conflictos = [];

  for (const inicioMs of fechas) {
    if (inicioMs < Date.now()) continue;
    const ocurrencia = diaLocal(inicioMs);
    if (yaHay.has(ocurrencia)) continue;

    // En fila y no en paralelo, a proposito: dos encuentros de la misma
    // persona no se pisan entre si, pero cada reserva lee la ocupacion del
    // dia y escribe en el calendario, y lanzarlas todas juntas contra la API
    // de Google es la forma segura de comerse un 429.
    const r = await reservarHorario({
      nombre: serie.nombre, email: serie.email, telefono: serie.telefono,
      modalidad: serie.modalidad,
      // El tipo y la duracion salen de la serie: los encuentros de Seba no
      // duran todos lo mismo, y antes esto forzaba una hora para todos.
      tipo: serie.tipo || motor.TIPO_DE_SERIE,
      duracionMin: motor.duracionDeSerie(serie, conf),
      serieId: serie.id,
      ocurrencia,
      enlacePersonal: serie.enlace || null,
    }, inicioMs, 'serie');

    if (r.error) {
      conflictos.push({ ocurrencia, inicio: isoLocal(inicioMs), motivo: r.error });
      continue;
    }
    creados.push({ ocurrencia, inicio: r.turno.inicio, turnoId: r.turnoId });
  }

  if (creados.length || conflictos.length) {
    await _db.collection('agenda_series').doc(serie.id).set({
      conflictos,
      extendida: new Date().toISOString(),
    }, { merge: true });
  }

  return { creados, conflictos };
}

// -------------------------------------------------------
// Cortar una repeticion vieja de Google Calendar
//
// Los encuentros habituales de Seba vivian como eventos repetidos puestos a
// mano. Cuando el sistema se hace cargo de una de esas personas, la
// repeticion vieja tiene que dejar de producir ocurrencias o cada encuentro
// quedaria dos veces en el calendario.
//
// Se le pone un UNTIL de ayer en lugar de borrarla: lo que ya paso queda
// donde esta. Borrarla se llevaria anios de encuentros del calendario, y eso
// no se puede deshacer.
// -------------------------------------------------------
// Los horarios que ocupa HOY una repeticion vieja, para poder descontarlos.
//
// Cuando el sistema se hace cargo de una persona, lo primero que hace es
// ensayar si sus encuentros se pueden tomar. Pero su repeticion vieja todavia
// esta viva, asi que freebusy la ve y el ensayo encuentra ocupado
// exactamente el horario de siempre: la serie choca contra si misma y nunca
// se puede adoptar. Para Seba el calendario se ve vacio en esa franja, porque
// lo unico que hay ahi es el encuentro de esa misma persona.
//
// Devuelve [inicio, fin] de cada ocurrencia del evento repetido en la
// ventana, y el ensayo descuenta de la ocupacion lo que arranque en esos
// instantes. Se compara por el instante de arranque y no por superposicion:
// descontar todo lo que se toque taparia un evento de verdad que empiece
// media hora despues.
async function instanciasDeRecurrencia(eventId, desdeMs, hastaMs) {
  if (!eventId) return [];
  try {
    const cal = getCalendarClient();
    const r = await cal.events.instances({
      calendarId: calendarioDeTurnos(),
      eventId,
      timeMin: new Date(desdeMs).toISOString(),
      timeMax: new Date(hastaMs).toISOString(),
      maxResults: 250,
      showDeleted: false,
    });
    return (r.data.items || [])
      .filter(ev => ev.status !== 'cancelled' && ev.start && ev.start.dateTime)
      .map(ev => [Date.parse(ev.start.dateTime), Date.parse(ev.end && ev.end.dateTime)]);
  } catch (e) {
    // Si no se pueden leer, el ensayo sigue con la ocupacion entera: va a
    // reportar conflicto y no se va a cortar nada. Falla del lado seguro.
    functions.logger.warn('No se pudieron leer las ocurrencias de la repeticion vieja', { eventId, error: e.message });
    return [];
  }
}

async function cortarRecurrencia(eventId) {
  const cal = getCalendarClient();
  const calendarId = calendarioDeTurnos();
  const actual = await cal.events.get({ calendarId, eventId });
  const reglas = actual.data.recurrence || [];
  if (!reglas.length) return { cortada: false, motivo: 'no_repite' };

  // AAAAMMDD de ayer, que es el formato de fecha de un UNTIL sin hora.
  const ayer = diaLocal(Date.now() - 86400000).replace(/-/g, '');
  const nuevas = reglas.map(regla => {
    if (!regla.startsWith('RRULE')) return regla;
    // Si ya tenia un UNTIL o un COUNT, se reemplaza: dos topes en la misma
    // regla la vuelven invalida.
    const limpia = regla.replace(/;?(UNTIL|COUNT)=[^;]*/g, '');
    return `${limpia};UNTIL=${ayer}`;
  });

  // sendUpdates: 'none' en los dos lados. Esto es higiene nuestra -- la
  // persona sigue teniendo su encuentro, solo que ahora lo crea el sistema --
  // y un mail de "evento cancelado" diria exactamente lo contrario.
  await cal.events.patch({ calendarId, eventId, requestBody: { recurrence: nuevas }, sendUpdates: 'none' });

  // El UNTIL no se lleva las ocurrencias que Seba edito a mano: una vez que
  // una instancia tiene cambios propios, Google la guarda aparte y sobrevive
  // al corte. Si quedan, el encuentro aparece dos veces: el que crea el
  // sistema y el resto de la repeticion vieja. Paso con Francisca y con Vir.
  let sueltas = 0;
  try {
    const inst = await cal.events.instances({
      calendarId, eventId,
      timeMin: new Date().toISOString(),
      timeMax: new Date(Date.now() + 400 * 86400000).toISOString(),
      maxResults: 250,
    });
    for (const i of (inst.data.items || [])) {
      if (i.status === 'cancelled') continue;
      await cal.events.delete({ calendarId, eventId: i.id, sendUpdates: 'none' });
      sueltas++;
    }
  } catch (e) {
    // Que queden es un encuentro duplicado en el calendario, molesto y
    // visible. No es motivo para deshacer el corte.
    functions.logger.warn('Quedaron ocurrencias sueltas de la repeticion vieja', { eventId, error: e.message });
  }

  return { cortada: true, reglas: nuevas, sueltas };
}

// -------------------------------------------------------
// Ensayar una serie: que pasaria si se materializara, sin escribir nada
//
// Existe para que adoptar una serie no sea un salto al vacio. Cortar la
// repeticion vieja del calendario es destructivo, asi que antes hay que saber
// si los encuentros se van a poder tomar: si no se puede, no se corta nada.
//
// Mira lo mismo que mira reservarHorario para una serie -- la ocupacion del
// calendario, los turnos del sitio y los espacios de las OTRAS series -- y
// con el mismo aire, que para un encuentro habitual es ninguno.
// -------------------------------------------------------
async function ensayarSerie(serie, ignorarRecurrencia = null) {
  const conf = await leerConfigAgenda();
  const hoy = diaLocal(Date.now());
  const hasta = diaLocal(Date.now() + (conf.ventanaSeriesDias || 60) * 86400000);
  const fechas = motor.fechasDeSerie(serie, hoy, hasta).filter(ms => ms >= Date.now());
  if (!fechas.length) return { fechas: [], conflictos: [] };

  const duracionMin = motor.duracionDeSerie(serie, conf);

  const desdeMs = msDeHoraLocal(diaLocal(fechas[0]), '00:00');
  const hastaMs = msDeHoraLocal(diaLocal(fechas[fechas.length - 1]), '23:59');

  const deTurnos = {};
  const [series, todoOcupado, propias] = await Promise.all([
    leerSeriesVigentes(),
    ocupacionEntre(desdeMs, hastaMs, deTurnos),
    instanciasDeRecurrencia(ignorarRecurrencia, desdeMs, hastaMs),
  ]);

  // Los encuentros de su propia repeticion vieja no son un conflicto: son
  // justamente lo que se esta por reemplazar.
  const arranques = new Set(propias.map(([a]) => a));
  const ocupados = arranques.size
    ? todoOcupado.filter(o => !(arranques.has(o[0]) && !o[2]))
    : todoOcupado;

  const conflictos = [];
  for (const inicioMs of fechas) {
    const finMs = inicioMs + duracionMin * 60000;
    const dia = diaLocal(inicioMs);
    const propios = motor.tramosDeSeries(dia, series, conf, {
      serieId: serie.id, ocurrencia: dia,
    }, deTurnos.materializadas, deTurnos.liberadas).map(s => [s.inicio, s.fin]);

    // El motivo dice contra que choca. "Ocupado" a secas mandaba a Seba a
    // mirar un calendario donde no hay nada: el espacio de otra persona es
    // una regla, no un evento, y hasta que no se dice no se puede adivinar.
    if (chocaCon(inicioMs, finMs, propios, 0)) {
      conflictos.push({ ocurrencia: dia, inicio: isoLocal(inicioMs), motivo: 'espacio_de_otra_persona' });
    } else if (chocaCon(inicioMs, finMs, ocupados, 0)) {
      conflictos.push({ ocurrencia: dia, inicio: isoLocal(inicioMs), motivo: 'ocupado_en_el_calendario' });
    }
  }
  return { fechas, conflictos };
}

// Un aviso por tanda, no uno por conflicto: si una semana se cruzan cinco
// encuentros, son cinco lineas de un mail y no cinco mails.
async function avisarConflictosDeSeries(pendientes) {
  if (!pendientes.length) return;
  const filas = pendientes.map(({ serie, conflictos }) => conflictos.map(c =>
    `<tr><td style="padding:8px;border-bottom:1px solid #eee;">${escapeHtml(serie.nombre || serie.email || '—')}</td>`
    + `<td style="padding:8px;border-bottom:1px solid #eee;">${escapeHtml(textoFechaLarga(Date.parse(c.inicio)))} a las ${escapeHtml(horaLocal(Date.parse(c.inicio)))}</td></tr>`
  ).join('')).join('');

  await mails.encolarMail(_db, {
    motivo: 'series-con-conflicto',
    para: AVISOS_INSCRIPCION,
    asunto: `⚠️ ${pendientes.length === 1 ? 'Una sesión' : `${pendientes.length} sesiones`} sin lugar en su horario`,
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        <p>Al estirar la agenda aparecieron encuentros quincenales que no se pudieron tomar porque el horario ya estaba ocupado. No se pisó nada: esos encuentros <strong>no están agendados</strong>.</p>
        <table style="width:100%;border-collapse:collapse;margin-top:12px;">${filas}</table>
        <p>Desde <a href="https://sebabru.com/consultas/admin/">el panel</a> podés moverlos o proponerle otro horario a la persona.</p>
      </div>
    `,
  });
}

// -------------------------------------------------------
// Los espacios libres, publicados en el calendario de Seba
//
// Para ver en Google Calendar, entre sus cosas, donde queda lugar para
// agendar a alguien. Un evento por tramo contiguo, no uno por horario.
//
// LA TRAMPA, y es la que decide todo el diseno: la ocupacion se lee de ESTE
// MISMO calendario con `freebusy`. Un evento normal que diga "libre" seria
// ocupacion para el motor, asi que taparia justo el hueco que anuncia y el
// sitio dejaria de ofrecer nada. Por eso van con
// `transparency: 'transparent'`, que en Calendar es "disponible" y es lo que
// hace que freebusy no los cuente.
//
// Si alguna vez se toca esta funcion: sin esa linea, la agenda se cierra
// sola y en silencio. El `freebusy` no distingue el titulo del evento.
// -------------------------------------------------------
const MARCA_LIBRE = 'sb-espacio-libre';
const COLOR_LIBRE = '2'; // verde salvia, distinto de los dos tipos de encuentro
// El aire entre encuentro y encuentro es parte del bloque: con cadencia 75 y
// sesiones de 60 son quince minutos que no son un hueco, son el respiro.
const TOLERANCIA_BLOQUE_MIN = 20;
// Tope de seguridad: si algo sale mal en el calculo, que no se le llenen
// trescientos eventos al calendario.
const MAX_EVENTOS_LIBRES = 120;

// Los eventos de espacio libre que ya estan publicados en un rango. Se
// reconocen por una propiedad privada y no por el titulo: un evento que Seba
// escriba a mano y se llame parecido no se toca.
async function espaciosLibresPublicados(desdeMs, hastaMs) {
  const r = await getCalendarClient().events.list({
    calendarId: calendarioDeTurnos(),
    timeMin: new Date(desdeMs).toISOString(),
    timeMax: new Date(hastaMs).toISOString(),
    privateExtendedProperty: `origen=${MARCA_LIBRE}`,
    maxResults: 2500,
    singleEvents: true,
  });
  return r.data.items || [];
}

// Que se publica: los horarios que el sitio ofrece DE VERDAD, en bloques.
//
// Se usa el tipo de una hora porque es el mas corto, asi que sus horarios son
// los que mejor dibujan el aire disponible; `cuantos` dice cuantos entran, y
// de ahi se deduce que dos seguidos alcanzan para una consulta de dos.
//
// La anticipacion se respeta (no se pasa `sinAnticipacion`): un hueco que
// nadie puede tomar porque faltan menos de 24 horas no es un espacio
// agendable, y anunciarlo seria prometer algo que la pantalla no ofrece.
// Se preguntan LOS DOS TIPOS, y eso no es un detalle: una franja puede estar
// marcada "solo consultas de dos horas", y mirando nada mas el tipo corto esa
// franja no da ningun espacio libre. Hasta el 27/11/2026 se preguntaba solo
// por `una-hora`, asi que la mayoria de las franjas -- que son de consulta --
// no se anunciaban en el calendario y parecia que no habia lugar.
//
// Cada tipo tiene su duracion y su anticipacion, asi que los horarios se
// calculan por separado y recien despues se fusionan: donde la franja acepta
// las dos cosas, los bloques se encimarian y el mismo rato saldria anunciado
// dos veces.
const TIPOS_DE_ESPACIO_LIBRE = ['dos-horas', 'una-hora'];

async function calcularEspaciosLibres(config) {
  const desde = diaLocal(Date.now());
  const hasta = sumarDias(desde, config.ventanaDias || 30);

  // Los extraordinarios se marcan, pero van en la MISMA bolsa: uno puesto
  // adentro de una franja de las de siempre se encimaria con ella y el mismo
  // rato saldria dos veces en el calendario, apilado. La marca sobrevive solo
  // si el bloque es extraordinario de punta a punta.
  const bloques = [];
  for (const tipoId of TIPOS_DE_ESPACIO_LIBRE) {
    const visibles = await slotsVisibles(config, desde, hasta, tipoId, MODO_PUBLICADO);
    const t = tipoDe(config, tipoId);
    bloques.push(
      ...motor.bloquesLibres(visibles.slots, t.duracionMin, TOLERANCIA_BLOQUE_MIN, tipoId)
        .map(b => ({ ...b, extra: false })),
      ...motor.bloquesLibres(visibles.excepcionales, t.duracionMin, TOLERANCIA_BLOQUE_MIN, tipoId)
        .map(b => ({ ...b, extra: true })),
    );
  }

  return motor.fusionarBloques(bloques, TOLERANCIA_BLOQUE_MIN)
    .sort((a, b) => a.inicio - b.inicio);
}

// Que entra en el rato que quedo libre. Se dice por tipo y no con un numero
// solo: "2 consultas o 4 sesiones" es lo que hace falta para saber a quien se
// le puede ofrecer ese hueco, y sumar los dos tipos daria un numero que no
// quiere decir nada (los mismos minutos contados dos veces).
function tituloDeEspacioLibre(bloque) {
  const partes = [];
  const consultas = (bloque.porTipo || {})['dos-horas'] || 0;
  const sesiones = (bloque.porTipo || {})['una-hora'] || 0;
  if (consultas) partes.push(consultas === 1 ? '1 consulta' : `${consultas} consultas`);
  if (sesiones) partes.push(sesiones === 1 ? '1 sesión' : `${sesiones} sesiones`);
  const que = partes.join(' o ') || 'espacio';
  return bloque.extra
    ? `Libre (extraordinario) · ${que}`
    : `Libre para agendar · ${que}`;
}

// Se borra lo publicado y se escribe de nuevo, en vez de comparar uno por uno.
// A este volumen -- treinta dias, un par de bloques por dia -- reconstruir es
// mas simple y no puede dejar un evento viejo dando vueltas, que es el error
// que importa: un hueco que ya se lleno y sigue anunciado.
async function publicarEspaciosLibres() {
  const config = await leerConfigAgenda(MODO_PUBLICADO);
  const cal = getCalendarClient();
  const desdeMs = msDeHoraLocal(diaLocal(Date.now()), '00:00');
  const hastaMs = msDeHoraLocal(sumarDias(diaLocal(Date.now()), (config.ventanaDias || 30) + 1), '00:00');

  const viejos = await espaciosLibresPublicados(desdeMs, hastaMs);
  for (const e of viejos) {
    try {
      await cal.events.delete({ calendarId: calendarioDeTurnos(), eventId: e.id, sendUpdates: 'none' });
    } catch (err) {
      // Uno que ya no esta no es un problema: se sigue con los demas.
      if (err.code !== 404 && err.code !== 410) {
        functions.logger.warn('No se pudo borrar un espacio libre viejo', { id: e.id, error: err.message });
      }
    }
  }

  // Con la agenda en pausa no se anuncia nada: no se puede agendar.
  if (config.pausado) {
    functions.logger.info('Espacios libres: la agenda esta pausada, se borraron y no se publica', {
      borrados: viejos.length,
    });
    return { borrados: viejos.length, creados: 0, pausado: true };
  }

  const bloques = (await calcularEspaciosLibres(config)).slice(0, MAX_EVENTOS_LIBRES);
  let creados = 0;
  for (const b of bloques) {
    try {
      await cal.events.insert({
        calendarId: calendarioDeTurnos(),
        requestBody: {
          summary: tituloDeEspacioLibre(b),
          description: 'Lo pone el sitio una vez por dia. Es lo que se ofrece en '
            + 'https://sebabru.com/consultas/agenda/ ; si alguien reserva, este bloque se '
            + 'actualiza en el proximo barrido.',
          start: { dateTime: isoLocal(b.inicio), timeZone: AGENDA_ZONA },
          end: { dateTime: isoLocal(b.fin), timeZone: AGENDA_ZONA },
          colorId: COLOR_LIBRE,
          // "Disponible", no "Ocupado". Sin esto el motor lee estos eventos
          // como ocupacion y cierra la agenda entera.
          transparency: 'transparent',
          // Para reconocerlos despues sin mirar el titulo.
          extendedProperties: { private: { origen: MARCA_LIBRE } },
          reminders: { useDefault: false, overrides: [] },
        },
        sendUpdates: 'none',
      });
      creados++;
    } catch (err) {
      functions.logger.warn('No se pudo publicar un espacio libre', {
        inicio: isoLocal(b.inicio), error: err.message,
      });
    }
  }

  functions.logger.info('Espacios libres publicados', { borrados: viejos.length, creados });
  return { borrados: viejos.length, creados };
}

// -------------------------------------------------------
// espaciosLibres: el trabajo diario que los dibuja en el calendario.
//
// Corre despues de extenderSeries (6:20) a proposito: los encuentros
// quincenales que entran hoy en la ventana ocupan su horario, y publicar
// antes anunciaria como libre algo que el barrido esta por tomar.
// -------------------------------------------------------
exports.espaciosLibres = onSchedule({
  schedule: '40 6 * * *',
  timeZone: 'America/Argentina/Cordoba',
  memory: '512MiB',
  timeoutSeconds: 540,
}, async () => {
  ensureInit();
  try {
    await publicarEspaciosLibres();
  } catch (e) {
    functions.logger.error('No se pudieron publicar los espacios libres', e.message);
  }
});

// -------------------------------------------------------
// extenderSeries: el trabajo diario que estira las quincenales.
//
// Una vez por dia alcanza: lo que cambia de un dia al otro es que entra una
// fecha nueva en la ventana de 60 dias, y una fecha por serie cada dos
// semanas no es algo que corra apurado.
// -------------------------------------------------------
exports.extenderSeries = onSchedule({
  schedule: '20 6 * * *',
  timeZone: 'America/Argentina/Cordoba',
  memory: '512MiB',
  timeoutSeconds: 540,
}, async () => {
  ensureInit();

  const config = await leerConfigAgenda();
  const snap = await _db.collection('agenda_series').where('estado', '==', 'activa').get();

  const pendientes = [];
  let creados = 0;

  for (const doc of snap.docs) {
    const serie = { id: doc.id, ...doc.data() };
    try {
      const r = await extenderSerie(serie, config);
      creados += r.creados.length;
      if (r.conflictos.length) pendientes.push({ serie, conflictos: r.conflictos });
    } catch (e) {
      // Una serie que falla no se lleva a las demas.
      functions.logger.error('No se pudo extender una serie', { serieId: doc.id, error: e.message });
    }
  }

  try {
    await avisarConflictosDeSeries(pendientes);
  } catch (e) {
    functions.logger.error('No se pudo avisar de los conflictos de series', e.message);
  }

  functions.logger.info('Series extendidas', {
    series: snap.size, encuentrosCreados: creados, conConflicto: pendientes.length,
  });
});

// -------------------------------------------------------
// revisarPendientes: el barrido diario de todo lo que quedo a medias.
//
// Hasta ahora nada miraba las colas. envios_carta y envios_titulo corren SIN
// retry, asi que un fallo dejaba el documento con enviado:null y ahi se
// quedaba para siempre; y los 82 logger.error de este archivo no le llegan a
// nadie, porque no hay ninguna alerta configurada sobre los logs.
//
// Un solo mail con todo, como avisarConflictosDeSeries. Si no hay nada, no
// manda nada: el silencio es la senal de que esta todo bien.
// -------------------------------------------------------
const UNA_HORA_MS = 60 * 60 * 1000;

async function contarPendientes() {
  const hace1h = new Date(Date.now() - UNA_HORA_MS).toISOString();
  const bloques = [];

  // Las consultas son a proposito de un solo where. Firestore pide un indice
  // compuesto para mezclar una igualdad con una desigualdad sobre campos
  // distintos, y un indice que falta tira en tiempo de ejecucion: el filtro
  // por antiguedad se hace aca, sobre pocos documentos.
  const mirar = async (titulo, consulta, sirve, comoFila) => {
    try {
      const snap = await consulta;
      const filas = snap.docs.filter(sirve).map(comoFila);
      if (filas.length) bloques.push({ titulo, filas });
    } catch (error) {
      // Una consulta que falla no se lleva al resto del informe.
      functions.logger.error(`No se pudo revisar ${titulo}:`, error.message);
      bloques.push({ titulo, filas: [`(no se pudo revisar: ${error.message})`] });
    }
  };

  const siempre = () => true;

  await mirar('Datos sin procesar',
    _db.collection('datos_sin_procesar').where('estado', '==', 'pendiente').limit(50).get(),
    siempre,
    d => `${d.data().endpoint} — ${d.data().motivo} — ${d.data().contacto?.email || 'sin mail'}`);

  await mirar('Mails sin salir (más de una hora)',
    _db.collection('mails_salientes').where('enviado', '==', null).limit(100).get(),
    // "creado" se guarda como ISO (ver mails.js), asi que se comparan textos.
    d => String(d.data().creado || '') < hace1h,
    d => `${d.data().motivo} → ${d.data().para}`);

  await mirar('Cartas de inscripción sin enviar',
    _db.collection('envios_carta').where('enviado', '==', null).limit(30).get(),
    siempre,
    d => `${d.id} — ${d.data().email || 'sin mail'}`);

  await mirar('Títulos sin enviar',
    _db.collection('envios_titulo').where('enviado', '==', null).limit(30).get(),
    siempre,
    d => `${d.id}`);

  // El padron. encolarPadron escribe "escrito: null" explicito justamente
  // para que esta consulta lo encuentre: un campo ausente no matchea.
  await mirar('Filas del padrón sin escribir',
    _db.collection('padron_pendientes').where('escrito', '==', null).limit(30).get(),
    siempre,
    d => `${d.data().cursoId || 'sin curso'} — ${d.data().valores?.email || 'sin mail'}`);

  // La planilla de Sheets, que hasta el 28/11/2026 no se barria: faltaba el
  // "escrito: null" explicito en encolarFilaPlanilla y sin el ningun where la
  // encontraba. Es la fila que lee Seba, asi que una que se trabe tiene que
  // salir en el resumen igual que las del padron.
  await mirar('Filas de la planilla sin escribir',
    _db.collection('filas_planilla').where('escrito', '==', null).limit(30).get(),
    siempre,
    d => `${d.id} — ${d.data().tipo || 'sin tipo'}`);

  // "fallo" es una marca de tiempo, no un booleano: se filtra por presencia.
  // La coleccion se vacia sola en el camino bueno, asi que es chica.
  // El where va en la consulta y no en el filtro de memoria, a diferencia de
  // los de arriba: aca la igualdad es sobre el mismo campo y no pide indice
  // compuesto. Antes era un limit(100) sin orden sobre la coleccion entera y
  // se filtraba despues, con un punto ciego real: los ids son hashes, asi que
  // esos 100 eran arbitrarios y el dia que la cola pasara de 100 documentos un
  // fallo podia no aparecer nunca en el resumen.
  await mirar('Contactos de Brevo que fallaron',
    _db.collection('brevo_contactos').orderBy('fallo', 'desc').limit(50).get(),
    d => Boolean(d.data().fallo),
    d => `${d.data().email || d.id} — ${d.data().error || 'sin detalle'}`);

  return bloques;
}

exports.revisarPendientes = onSchedule({
  schedule: '40 6 * * *',
  timeZone: 'America/Argentina/Cordoba',
  memory: '512MiB',
  timeoutSeconds: 540,
}, async () => {
  ensureInit();

  let bloques = [];
  try {
    bloques = await contarPendientes();
  } catch (error) {
    functions.logger.error('No se pudo armar el resumen de pendientes:', error.message);
    return;
  }

  const total = bloques.reduce((suma, b) => suma + b.filas.length, 0);
  if (!total) {
    functions.logger.info('Revisión diaria: nada pendiente.');
    return;
  }

  const secciones = bloques.map(b => `
    <h3 style="margin:18px 0 6px;font-size:1em;">${escapeHtml(b.titulo)} (${b.filas.length})</h3>
    <ul style="margin:0;padding-left:18px;">
      ${b.filas.map(f => `<li>${escapeHtml(String(f))}</li>`).join('')}
    </ul>`).join('');

  try {
    await mails.encolarMail(_db, {
      para: AVISOS_INSCRIPCION,
      asunto: `Quedaron ${total} cosas pendientes`,
      motivo: 'revision-diaria',
      // Un mail por dia: si el barrido se repite, reescribe el mismo documento.
      id: `revision-${diaDeHoy()}`,
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        <p>La revisión de hoy encontró <strong>${total}</strong> cosas que quedaron a medias.</p>
        ${secciones}
        <p style="margin-top:20px;">Los datos sin procesar están en el panel de la escuela,
        en la pestaña <strong>Pendientes</strong>, con todo lo que escribió cada persona.</p>
      </div>`,
    });
  } catch (error) {
    functions.logger.error('No se pudo mandar el resumen de pendientes:', error.message);
  }

  functions.logger.info('Revisión diaria', { total, bloques: bloques.length });
});

// -------------------------------------------------------
// miAgenda: todo lo que ve la persona al entrar.
// -------------------------------------------------------
exports.miAgenda = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  ensureInit();

  if (!(await checkRateLimit('miAgenda', req, 60))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  try {
    const persona = await identificarPersona(req);
    if (!persona) return res.status(403).json({ error: 'sin_acceso' });

    // Lo unico que se puede cambiar de aca: si quiere o no el recordatorio.
    // Va por POST en el mismo endpoint y no en uno propio porque es un
    // casillero, y una function mas son 425 archivos mas que cargar en frio.
    if (req.method === 'POST') {
      if (sanitizeTexto(req.body?.accion, 40) !== 'notificaciones') {
        return res.status(400).json({ error: 'accion_desconocida' });
      }
      const series = await seriesDePersona(persona);
      const serieId = sanitizeTexto(req.body?.serie, 64);
      // Que la serie sea de esta persona lo decide la lista que trajimos por
      // su mail, nunca el id que vino en el cuerpo.
      if (!series.some(s => s.id === serieId)) {
        return res.status(404).json({ error: 'serie_no_encontrada' });
      }
      await _db.collection('agenda_series').doc(serieId).set({
        notificaciones: {
          cambios: true,
          recordatorio: req.body?.recordatorio !== false,
        },
      }, { merge: true });
      return res.status(200).json({ ok: true });
    }

    const [config, series] = await Promise.all([leerConfigAgenda(), seriesDePersona(persona)]);
    const turnos = await turnosDePersona(persona, series);

    return res.status(200).json({
      ok: true,
      via: persona.via,
      nombre: persona.nombre || (series[0] && series[0].nombre) || '',
      zona: AGENDA_ZONA,
      pausado: config.pausado === true,
      series: series.map(s => ({
        id: s.id,
        diaSemana: s.diaSemana,
        hora: s.hora,
        estado: s.estado || 'activa',
        notificaciones: s.notificaciones || { cambios: true, recordatorio: true },
      })),
      turnos: turnos.map(t => turnoParaPersona(t, config)),
    });

  } catch (error) {
    if (error.message === 'calendar_no_disponible') {
      return res.status(503).json({ error: 'calendar_no_disponible' });
    }
    functions.logger.error('Error en miAgenda:', error.message);
    return res.status(500).json({ error: 'fallo' });
  }
});

// -------------------------------------------------------
// El turno de esta persona, o null. Es el control de que nadie toque el
// turno de otro: se compara por mail y por serie, nunca por lo que diga la
// peticion.
// -------------------------------------------------------
async function turnoDePersona(turnoId, persona, series) {
  if (!turnoId) return null;
  const snap = await _db.collection('agenda_turnos').doc(turnoId).get();
  if (!snap.exists) return null;
  const t = snap.data();
  if (t.estado !== 'reservado') return null;
  if (!esTurnoDe(t, persona, new Set(series.map(x => x.id)))) return null;
  return { id: snap.id, ...t };
}

// -------------------------------------------------------
// miDisponibilidad: los horarios a los que esta persona puede mover un
// turno suyo. Van con el tipo de ESE turno: una sesion de una hora no ve
// los mismos horarios que una consulta de dos.
// -------------------------------------------------------
exports.miDisponibilidad = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('miDisponibilidad', req, 120))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  try {
    const persona = await identificarPersona(req);
    if (!persona) return res.status(403).json({ error: 'sin_acceso' });

    const [config, series] = await Promise.all([leerConfigAgenda(), seriesDePersona(persona)]);
    const turno = await turnoDePersona(sanitizeTexto(req.query.turno, 64), persona, series);
    if (!turno) return res.status(404).json({ error: 'turno_no_encontrado' });

    const t = tipoDe(config, turno.tipo);
    if (config.pausado) {
      return res.status(200).json({ ok: true, pausado: true, slots: [], excepcionales: [], bloqueados: [] });
    }

    const visibles = await slotsVisibles(
      config,
      sanitizeTexto(req.query.desde, 10),
      sanitizeTexto(req.query.hasta, 10),
      turno.tipo
    );

    // El horario que esta persona ya tiene no figura como libre (lo ocupa
    // ella), y tiene que poder volver a elegirlo: si no, mover el turno y
    // arrepentirse es un camino sin vuelta.
    const propio = isoLocal(turno.inicio.toMillis());
    const slots = visibles.slots.includes(propio)
      ? visibles.slots
      : [...visibles.slots, propio].sort();

    return res.status(200).json({
      ok: true,
      zona: AGENDA_ZONA,
      tipo: t.id,
      tipoNombre: t.nombre,
      duracionMin: turno.duracionMin || t.duracionMin,
      desde: visibles.desde,
      hasta: visibles.hasta,
      slots,
      excepcionales: visibles.excepcionales,
      bloqueados: visibles.bloqueados,
      actual: propio,
    });

  } catch (error) {
    if (error.message === 'calendar_no_disponible') {
      return res.status(503).json({ error: 'calendar_no_disponible' });
    }
    functions.logger.error('Error en miDisponibilidad:', error.message);
    return res.status(500).json({ error: 'fallo' });
  }
});

// -------------------------------------------------------
// miCambio: mover un turno propio a otro horario.
//
// El orden es el del apartado 10 y no se cambia: identidad, anticipacion,
// disponibilidad, reservar lo nuevo y recien ahi soltar lo viejo. De eso
// ultimo se encarga reservarHorario, que es el mismo codigo que usa la
// agenda de siempre.
// -------------------------------------------------------
exports.miCambio = functions.runWith({ memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  if (!(await checkRateLimit('miCambio', req, 20))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  try {
    const persona = await identificarPersona(req);
    if (!persona) return res.status(403).json({ error: 'sin_acceso' });

    const [config, series] = await Promise.all([leerConfigAgenda(), seriesDePersona(persona)]);
    const turno = await turnoDePersona(sanitizeTexto(req.body?.turno, 64), persona, series);
    if (!turno) return res.status(404).json({ error: 'turno_no_encontrado' });

    const t = tipoDe(config, turno.tipo);
    const inicioViejoMs = turno.inicio.toMillis();

    // La regla de las 12 horas, en el servidor. La pantalla ya la respeta,
    // pero la pantalla no es donde se decide.
    if (!motor.puedeCambiar(inicioViejoMs, t)) {
      return res.status(409).json({
        error: 'muy_tarde',
        horas: t.anticipacionCambioHoras,
      });
    }

    const inicioMs = Date.parse(sanitizeTexto(req.body?.inicio, 40));
    if (!Number.isFinite(inicioMs)) return res.status(400).json({ error: 'horario_invalido' });
    // Pedir el horario que ya se tiene no es un cambio. Se compara el instante
    // y no el id derivado: el id de un turno que el panel creo superpuesto
    // lleva un sufijo, asi que idDeTurno(inicioMs) no coincidiria y "moverlo a
    // su propia hora" dispararia una reserva de verdad.
    if (turno.inicio.toMillis() === inicioMs) return res.status(200).json({ ok: true, sinCambios: true });

    const r = await reservarHorario({
      nombre: turno.nombre, email: turno.email, telefono: turno.telefono,
      modalidad: turno.modalidad, tipo: turno.tipo,
      pedidoId: turno.pedidoId || null,
      serieId: turno.serieId || null,
      // El encuentro sigue siendo el mismo, aunque cambie de dia.
      ocurrencia: turno.ocurrencia || null,
      turnoAnterior: turno.id,
      enlacePersonal: turno.pedidoId ? urlDeAgenda(turno.pedidoId) : null,
    }, inicioMs, 'persona');
    if (r.error) return res.status(r.status).json({ error: r.error });

    functions.logger.info('Turno movido desde el espacio personal', {
      de: turno.id, a: r.turnoId, via: persona.via, serieId: turno.serieId || null,
    });

    return res.status(200).json({ ok: true, turno: r.turno });

  } catch (error) {
    if (error.message === 'calendar_no_disponible') {
      return res.status(503).json({ error: 'calendar_no_disponible' });
    }
    functions.logger.error('Error en miCambio:', error.message);
    return res.status(500).json({ error: 'fallo' });
  }
});

// -------------------------------------------------------
// adminAgenda: todo lo que hace Seba desde /consultas/admin/.
//
// El panel no lee Firestore directo: pasa por aca. Asi las colecciones de
// la agenda quedan cerradas al cliente en firestore.rules y hay un solo
// lugar donde mirar quien toca que.
// -------------------------------------------------------
async function sesionDeAdmin(req) {
  const cabecera = req.headers.authorization || '';
  if (!cabecera.startsWith('Bearer ')) return null;
  try {
    const token = await admin.auth().verifyIdToken(cabecera.replace('Bearer ', ''));
    return token.admin === true ? token : null;
  } catch (_) {
    return null;
  }
}

function fechaValida(f) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(f || ''));
}

// Una serie del panel, campo por campo. Devuelve { serie } o { error }.
// `previa` es la serie tal como esta guardada, y solo se usa para los campos
// que el formulario del panel no manda. Sin ella, editar o pausar a alguien le
// reponia el `tipo` en 'una-hora' y le volvia a prender las notificaciones:
// una serie de 75 o 120 minutos se rebajaba a 60 sin que nada lo dijera, y eso
// es lo que decide cuanto espacio se protege. Un alta no tiene previa y usa
// los defaults, que es lo correcto.
function serieSaneada(cruda, previa = null) {
  const nombre = sanitizeTexto(cruda?.nombre, 200);
  const email = sanitizeTexto(cruda?.email, 200).toLowerCase();
  const diaSemana = Math.round(Number(cruda?.diaSemana));
  const hora = sanitizeTexto(cruda?.hora, 5);

  if (!nombre) return { error: 'falta_nombre' };
  // El mail es opcional, pero si viene tiene que ser un mail.
  //
  // Opcional porque los encuentros habituales de Seba vivian como eventos
  // puestos a mano en su calendario y casi ninguno tiene el mail anotado.
  // Exigirlo dejaba la agenda de anios afuera del sistema por un dato que
  // Seba tiene en otro lado. Una serie sin mail existe, ocupa su horario y se
  // ve en el panel; lo que no puede es recibir el enlace personal ni la
  // invitacion al encuentro, y el panel lo avisa.
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'email_invalido' };
  if (!Number.isFinite(diaSemana) || diaSemana < 0 || diaSemana > 6) return { error: 'dia_invalido' };
  if (minutosDeHora(hora) === null) return { error: 'hora_invalida' };

  // El ancla es la fecha del primer encuentro, de la que se cuentan las
  // quincenas. Si no viene, es el proximo dia de la semana que corresponda:
  // es lo que se espera al cargar a alguien que arranca ahora.
  let ancla = sanitizeTexto(cruda?.ancla, 10);
  if (!fechaValida(ancla)) {
    ancla = diaLocal(Date.now());
    while (diaDeSemana(ancla) !== diaSemana) ancla = sumarDias(ancla, 1);
  }
  // Un ancla que no cae en el dia de la serie haria que las fechas salieran
  // todas el dia equivocado, en silencio.
  if (diaDeSemana(ancla) !== diaSemana) return { error: 'ancla_no_coincide' };

  // Hasta cuando. Vacio es lo normal y significa indefinido: el espacio es de
  // esa persona hasta que Seba lo de de baja, no hasta donde llego el ultimo
  // barrido.
  const hastaCrudo = sanitizeTexto(cruda?.hasta, 10);
  const hasta = fechaValida(hastaCrudo) ? hastaCrudo : null;
  if (hasta && hasta < ancla) return { error: 'hasta_antes_del_ancla' };

  // Cada cuanto, y cuanto dura. Los encuentros de Seba duran 55, 60, 75 y 120
  // minutos segun la persona, asi que la duracion no puede salir de un tipo
  // fijo. Sin duracion escrita, la del tipo.
  const frecuencia = cruda?.frecuencia === 'semanal' ? 'semanal' : 'quincenal';
  const tipoPrevio = previa && motor.TIPOS_POR_DEFECTO[previa.tipo] ? previa.tipo : 'una-hora';
  const tipo = motor.TIPOS_POR_DEFECTO[cruda?.tipo] ? cruda.tipo : tipoPrevio;
  const duracionCruda = Math.round(Number(cruda?.duracionMin));
  const duracionMin = Number.isFinite(duracionCruda) && duracionCruda >= 15 && duracionCruda <= MAX_TURNO_MIN
    ? duracionCruda
    : null;

  // Las notificaciones las maneja la persona desde su enlace, no el panel: si
  // el formulario no las manda, manda lo que ella eligio.
  const notis = cruda?.notificaciones || (previa && previa.notificaciones) || {};
  return {
    serie: {
      nombre, email, hora, diaSemana, ancla, hasta,
      frecuencia, tipo, duracionMin,
      telefono: sanitizeTexto(cruda?.telefono, 50),
      modalidad: cruda?.modalidad === 'Presencial' ? 'Presencial' : 'Online',
      estado: cruda?.estado === 'pausada' ? 'pausada' : 'activa',
      notificaciones: {
        cambios: notis.cambios !== false,
        recordatorio: notis.recordatorio !== false,
      },
    },
  };
}

// Un horario excepcional del panel. Dos formas: con fecha, o recurrente por
// dia de la semana.
// Un bloqueo, validado en un solo lugar: lo usan el alta y la edicion.
//
// El tramo horario y los tipos son opcionales, y su ausencia es lo que
// significaban los bloqueos de antes: el dia entero, para todo. Por eso van
// como null y [] y no se inventan valores. Emite TODAS las claves en las dos
// ramas porque se guarda con `set merge`: si la rama sin horas no escribiera
// los null, un bloqueo creado con horario y editado a dia entero seguiria
// cerrando solo ese tramo mientras la pantalla dice el dia completo.
function bloqueoSaneado(cruda) {
  const desde = cruda?.desde, hasta = cruda?.hasta;
  if (!fechaValida(desde) || !fechaValida(hasta) || hasta < desde) {
    return { error: 'fechas_invalidas' };
  }

  const desdeHora = sanitizeTexto(cruda?.desdeHora, 5);
  const hastaHora = sanitizeTexto(cruda?.hastaHora, 5);
  const conHoras = minutosDeHora(desdeHora) !== null && minutosDeHora(hastaHora) !== null;
  if (conHoras && minutosDeHora(hastaHora) <= minutosDeHora(desdeHora)) {
    return { error: 'horas_invalidas' };
  }

  return {
    bloqueo: {
      desde, hasta,
      desdeHora: conHoras ? desdeHora : null,
      hastaHora: conHoras ? hastaHora : null,
      tipos: Array.isArray(cruda?.tipos)
        ? cruda.tipos.filter(t => motor.TIPOS_POR_DEFECTO[t])
        : [],
      motivo: sanitizeTexto(cruda?.motivo, 200),
    },
  };
}

function excepcionalSaneado(cruda) {
  const desde = sanitizeTexto(cruda?.desde, 5);
  const hasta = sanitizeTexto(cruda?.hasta, 5);
  const a = minutosDeHora(desde);
  const b = minutosDeHora(hasta);
  if (a === null || b === null || b <= a) return { error: 'horas_invalidas' };

  // Por defecto, solo para las consultas de dos horas. Abrirlo a una sesion
  // de una hora es algo que hay que pedir expresamente.
  const tipos = Array.isArray(cruda?.tipos)
    ? cruda.tipos.filter(t => motor.TIPOS_POR_DEFECTO[t])
    : [];
  // Las DOS ramas emiten TODAS las claves, y eso no es prolijidad: es lo que
  // hace que editar un extra funcione. Se guardan con `set merge`, asi que si
  // la rama de fecha no escribiera `repite: false` y `diaSemana: null`, un
  // extra creado como recurrente y editado a una fecha sola conservaria
  // `repite: true`, el motor branchearia por ahi y el extra seguiria cayendo
  // todas las semanas mientras la pantalla muestra una fecha. En silencio.
  const base = {
    desde, hasta,
    tipos: tipos.length ? tipos : [motor.TIPO_POR_DEFECTO],
    motivo: sanitizeTexto(cruda?.motivo, 200),
    // Si tomar uno cierra los otros extras de ese dia. El panel lo ofrece
    // prendido, pero un campo ausente vale false: los extras que ya estan
    // guardados no se reinterpretan por abajo.
    unicoPorDia: cruda?.unicoPorDia === true,
    repite: false,
    fecha: null,
    diaSemana: null,
    frecuencia: 'semanal',
    ancla: null,
    desdeFecha: null,
    hastaFecha: null,
  };

  if (cruda?.repite === true) {
    const diaSemana = Math.round(Number(cruda?.diaSemana));
    if (!Number.isFinite(diaSemana) || diaSemana < 0 || diaSemana > 6) return { error: 'dia_invalido' };
    const desdeFecha = sanitizeTexto(cruda?.desdeFecha, 10);
    const hastaFecha = sanitizeTexto(cruda?.hastaFecha, 10);
    const frecuencia = cruda?.frecuencia === 'quincenal' ? 'quincenal' : 'semanal';
    let ancla = null;
    if (frecuencia === 'quincenal') {
      const anclaCruda = sanitizeTexto(cruda?.ancla, 10);
      if (fechaValida(anclaCruda)) {
        ancla = anclaCruda;
        let vueltas = 0;
        while (diaDeSemana(ancla) !== diaSemana && vueltas < 7) { ancla = sumarDias(ancla, 1); vueltas++; }
      }
    }
    return {
      excepcional: {
        ...base, repite: true, diaSemana, frecuencia, ancla,
        desdeFecha: fechaValida(desdeFecha) ? desdeFecha : null,
        hastaFecha: fechaValida(hastaFecha) ? hastaFecha : null,
      },
    };
  }

  const fecha = sanitizeTexto(cruda?.fecha, 10);
  if (!fechaValida(fecha)) return { error: 'fecha_invalida' };
  return { excepcional: { ...base, fecha } };
}

// El mail con el enlace personal. Voz de Seba, primera persona del singular,
// y el enlace escrito entero: es un mail que alguien puede querer reenviarse
// o guardar, y un boton sin URL visible no se puede copiar.
async function mandarEnlacePersonal(duena, url, esSerie) {
  const parrafos = [
    duena.nombre ? `Hola, ${escapeHtml(duena.nombre)}:` : 'Hola:',
    esSerie
      ? 'Te paso tu enlace propio para ver y cambiar el horario de nuestros encuentros. No hace falta contraseña: con entrar ahí ya estás adentro de tu espacio.'
      : 'Te paso tu enlace propio para ver y cambiar el horario de tu consulta. No hace falta contraseña: con entrar ahí ya estás adentro.',
    `<a href="${url}">${url}</a>`,
    'Te recomiendo guardarlo: es el mismo siempre, así que lo podés usar cada vez que necesites mover un encuentro.',
    esSerie
      ? 'Los cambios se pueden hacer hasta 12 horas antes del encuentro. Si se te complica con menos tiempo que eso, escribime y lo vemos.'
      : 'Si necesitás cambiarla con poco tiempo, escribime y lo vemos.',
    'Un abrazo,<br>Seba',
  ];

  await mails.encolarMail(_db, {
    motivo: 'enlace-personal',
    para: duena.email,
    asunto: esSerie ? 'Tu espacio para cambiar el horario de los encuentros' : 'Tu enlace para gestionar la consulta',
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        ${parrafos.map(t => `<p>${t}</p>`).join('')}
        ${pieDeMail()}
      </div>
    `,
    texto: textoDeParrafos(parrafos),
  });
}

// La configuracion que llega del panel se reconstruye campo por campo: lo
// que no este en esta lista no entra en Firestore.
function configSaneada(cruda) {
  const entero = (v, min, max, porDefecto) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= min && n <= max ? n : porDefecto;
  };
  const semana = {};
  for (let d = 0; d <= 6; d++) {
    const franjas = Array.isArray(cruda?.semana?.[String(d)]) ? cruda.semana[String(d)] : [];
    const limpias = [];
    for (const f of franjas.slice(0, 6)) {
      const desde = minutosDeHora(f?.desde);
      const hasta = minutosDeHora(f?.hasta);
      if (desde === null || hasta === null || hasta <= desde) continue;

      // Cada cuanto cae la franja, y para que tipos de turno sirve. Las dos
      // cosas existen para el mismo caso real: hay un viernes que Seba da
      // sesiones y un viernes que da consultas. Antes eso se armaba con
      // bloqueos puestos a mano, uno por cada viernes.
      //
      // Los defaults son los que dejan a las franjas ya guardadas
      // significando exactamente lo mismo: semanal y para todos los tipos.
      const frecuencia = f?.frecuencia === 'quincenal' ? 'quincenal' : 'semanal';
      const tipos = Array.isArray(f?.tipos)
        ? f.tipos.filter(t => motor.TIPOS_POR_DEFECTO[t])
        : [];

      // El ancla se acomoda al dia de la franja. Un ancla de otro dia de la
      // semana no tiene sentido -- la franja es de los viernes, el ancla dice
      // desde que viernes -- y el motor ya es defensivo, pero guardarla
      // derecha evita que el panel muestre una fecha que no es la que manda.
      let ancla = null;
      if (frecuencia === 'quincenal') {
        const cruda2 = sanitizeTexto(f?.ancla, 10);
        if (fechaValida(cruda2)) {
          ancla = cruda2;
          let vueltas = 0;
          while (diaDeSemana(ancla) !== d && vueltas < 7) { ancla = sumarDias(ancla, 1); vueltas++; }
        }
      }

      limpias.push({ desde: f.desde, hasta: f.hasta, frecuencia, ancla, tipos });
    }
    if (limpias.length) semana[String(d)] = limpias;
  }

  // Los tipos de turno: solo los ids que el motor conoce y solo los campos
  // previstos, igual que con la semana. Y solo se guarda el tipo que el panel
  // haya mandado: lo que no venga se queda con el valor de fabrica del motor,
  // en lugar de quedar congelado aca una copia que despues se desactualiza.
  const tipos = {};
  for (const [id, base] of Object.entries(motor.TIPOS_POR_DEFECTO)) {
    const crudo = cruda?.tipos?.[id];
    if (!crudo) continue;
    tipos[id] = {
      duracionMin: entero(crudo.duracionMin, 15, MAX_TURNO_MIN, base.duracionMin),
      granularidadMin: entero(crudo.granularidadMin, 5, 240, base.granularidadMin),
      bufferMin: entero(crudo.bufferMin, 0, 240, base.bufferMin),
      anticipacionHoras: entero(crudo.anticipacionHoras, 0, 720, base.anticipacionHoras),
      anticipacionCambioHoras: entero(crudo.anticipacionCambioHoras, 0, 720, base.anticipacionCambioHoras),
    };
  }

  return {
    zona: AGENDA_ZONA,
    duracionMin: entero(cruda?.duracionMin, 15, MAX_TURNO_MIN, 120),
    bufferMin: entero(cruda?.bufferMin, 0, 240, 15),
    granularidadMin: entero(cruda?.granularidadMin, 5, 240, 30),
    // Null es "sin cadencia compartida", que es lo que vale hoy. entero()
    // devuelve el valor por defecto ante cualquier cosa que no sea un numero
    // en rango, asi que un campo vacio en el panel la apaga.
    cadenciaMin: entero(cruda?.cadenciaMin, 15, 240, null),
    anticipacionHoras: entero(cruda?.anticipacionHoras, 0, 720, 48),
    ventanaDias: entero(cruda?.ventanaDias, 1, 365, 60),
    ventanaSeriesDias: entero(cruda?.ventanaSeriesDias, 1, 365, 60),
    semana,
    tipos,
    pausado: cruda?.pausado === true,
  };
}

// El timeout no es el de fabrica (60 s) porque crear una serie materializa
// sus encuentros en el acto, uno por uno: cada uno le pregunta la ocupacion a
// Google Calendar y le escribe un evento. Con una serie semanal son ocho o
// nueve encuentros en fila, y en fila es a proposito (todos juntos contra la
// API de Google es la forma segura de comerse un 429). Con 60 s se corta a la
// mitad y la serie queda con parte de sus encuentros tomados.
exports.adminAgenda = functions.runWith({ timeoutSeconds: 300, memory: '512MB' }).https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  ensureInit();

  const sesion = await sesionDeAdmin(req);
  if (!sesion) return res.status(403).json({ error: 'no_autorizado' });

  if (!(await checkRateLimit('adminAgenda', req, 200))) {
    return res.status(429).json({ error: 'Demasiados pedidos. Probá de nuevo en unos minutos.' });
  }

  const accion = sanitizeTexto(req.body?.accion, 40);

  try {
    switch (accion) {

      // Todo lo que el panel necesita para pintarse: configuracion,
      // bloqueos y los turnos de la ventana que pide.
      case 'listar': {
        const desde = fechaValida(req.body?.desde) ? req.body.desde : diaLocal(Date.now() - 30 * 86400000);
        const hasta = fechaValida(req.body?.hasta) ? req.body.hasta : diaLocal(Date.now() + 120 * 86400000);
        const snap = await _db.collection('agenda_turnos')
          .where('inicio', '>=', new Date(msDeHoraLocal(desde, '00:00')))
          .where('inicio', '<=', new Date(msDeHoraLocal(hasta, '23:59')))
          .orderBy('inicio')
          .get();
        const turnos = snap.docs.map(d => {
          const t = d.data();
          return {
            id: d.id,
            estado: t.estado,
            inicio: isoLocal(t.inicio.toMillis()),
            fin: isoLocal(t.fin.toMillis()),
            nombre: t.nombre || '', email: t.email || '', telefono: t.telefono || '',
            modalidad: t.modalidad || '',
            pedidoId: t.pedidoId || null,
            enCalendario: !!t.eventId,
          };
        });
        const [bloqueosSnap, borrador, publicada, excepcionales] = await Promise.all([
          _db.collection('agenda_bloqueos').get(),
          leerConfigAgenda(MODO_BORRADOR),
          leerConfigAgenda(MODO_PUBLICADO),
          leerExcepcionales(MODO_BORRADOR),
        ]);
        const bloqueos = bloqueosSnap.docs.map(d => ({ id: d.id, ...d.data() }));

        // Si hay algo sin publicar. Se compara el JSON de las dos
        // configuraciones (son planas y chicas) y se cuenta lo que este
        // marcado como borrador. Al panel le alcanza con saber que si: el
        // detalle de que cambio lo ve en la pantalla, que es donde lo
        // acaba de tocar.
        const sinPublicar = bloqueos.filter(b => b.borrador === true).length
          + excepcionales.filter(e => e.borrador === true).length;
        const hayCambios = sinPublicar > 0
          || JSON.stringify(configSaneada(borrador)) !== JSON.stringify(configSaneada(publicada));

        return res.status(200).json({
          ok: true,
          config: borrador,
          publicada,
          hayCambios,
          sinPublicar,
          turnos,
          bloqueos,
          excepcionales,
        });
      }

      // Lo que necesita la vista previa del panel: un pedido con el que
      // abrir la pagina publica de verdad, y los horarios que esa pagina va
      // a ofrecer. Es un pedido unico y fijo, asi no acumula basura, y
      // reservarTurno lo rechaza por origen.
      case 'previsualizar': {
        const modalidad = req.body?.modalidad === 'Presencial' ? 'Presencial' : 'Online';
        // Se puede mirar la pagina con cualquiera de los dos tipos: lo que
        // ve quien pide una consulta de dos horas no es lo mismo que ve
        // quien mueve una sesion de una.
        const tipo = motor.TIPOS_POR_DEFECTO[req.body?.tipo] ? req.body.tipo : motor.TIPO_POR_DEFECTO;
        await _db.collection('agenda_pedidos').doc('previsualizacion').set({
          origen: 'previsualizacion',
          nombre: '', email: '', telefono: '',
          modalidad,
          // El tipo se guarda en el pedido de la vista previa, no se pasa
          // por la URL: asi la pagina publica lo recibe por el mismo camino
          // que lo recibe para una persona de verdad.
          tipo,
          turnoId: null,
          visto: new Date().toISOString(),
        }, { merge: true });

        // El borrador, igual que la pagina que se abre en el iframe: los dos
        // tienen que estar mirando lo mismo.
        const config = await leerConfigAgenda(MODO_BORRADOR);
        // Sin desde ni hasta: los mismos valores por defecto que usa la
        // pagina, para que los horarios sean exactamente los que se ofrecen.
        const visibles = config.pausado
          ? { desde: null, hasta: null, slots: [], excepcionales: [], bloqueados: [] }
          : await slotsVisibles(config, null, null, tipo, MODO_BORRADOR);

        return res.status(200).json({
          ok: true,
          p: 'previsualizacion',
          t: tokenDeAgenda('previsualizacion'),
          zona: AGENDA_ZONA,
          pausado: config.pausado === true,
          tipo: tipoDe(config, tipo).id,
          duracionMin: tipoDe(config, tipo).duracionMin,
          desde: visibles.desde,
          hasta: visibles.hasta,
          slots: visibles.slots,
          excepcionales: visibles.excepcionales,
          bloqueados: visibles.bloqueados,
        });
      }

      // Guardar es guardar EL BORRADOR. Lo publicado no se toca mas que con
      // la accion de abajo: esa es toda la idea.
      case 'guardarConfig': {
        const limpia = configSaneada(req.body?.config);
        await _db.collection('agenda_config').doc(MODO_BORRADOR).set(limpia);
        functions.logger.info('Borrador de la agenda guardado', { por: sesion.email });
        return res.status(200).json({ ok: true, config: limpia });
      }

      case 'publicar': {
        const borrador = await leerConfigAgenda(MODO_BORRADOR);
        // Se vuelve a sanear antes de publicar: el borrador se escribio ya
        // saneado, pero esto es lo que sale al publico y no cuesta nada.
        await _db.collection('agenda_config').doc(MODO_PUBLICADO).set(configSaneada(borrador));

        // Y los bloqueos y excepcionales en preparacion dejan de serlo. En
        // lote: o salen todos o no sale ninguno, porque publicar la mitad de
        // una configuracion es peor que no publicarla.
        const lote = _db.batch();
        let marcados = 0;
        for (const coleccion of ['agenda_bloqueos', 'agenda_excepcionales']) {
          const pendientes = await _db.collection(coleccion).where('borrador', '==', true).get();
          for (const d of pendientes.docs) {
            // `previo` se va con la publicacion: era la copia para poder
            // descartar, y lo editado acaba de volverse lo vigente.
            lote.update(d.ref, { borrador: false, publicado: new Date().toISOString(), previo: null });
            marcados++;
          }
        }
        if (marcados) await lote.commit();

        functions.logger.info('Agenda publicada', { por: sesion.email, marcados });
        return res.status(200).json({ ok: true, marcados });
      }

      case 'descartarBorrador': {
        const publicada = await leerConfigAgenda(MODO_PUBLICADO);
        await _db.collection('agenda_config').doc(MODO_BORRADOR).set(configSaneada(publicada));

        // Lo que se creo para el borrador y nunca se publico se borra: no
        // tiene sentido conservar un bloqueo que se descarto.
        //
        // Pero uno que YA se publico y despues se edito no se puede borrar:
        // descartar la edicion tiene que devolverlo a lo publicado, no
        // hacerlo desaparecer. Se nota en cuanto los extraordinarios se
        // pueden editar -- antes de eso un documento publicado nunca volvia a
        // tener borrador: true -- y perder un espacio abierto porque se
        // descarto un cambio de horario seria perder un dato.
        const lote = _db.batch();
        let borrados = 0;
        let devueltos = 0;
        for (const coleccion of ['agenda_bloqueos', 'agenda_excepcionales']) {
          const pendientes = await _db.collection(coleccion).where('borrador', '==', true).get();
          for (const d of pendientes.docs) {
            const datos = d.data();
            if (!datos.publicado) {
              lote.delete(d.ref);
              borrados++;
              continue;
            }
            // Vuelve a lo que estaba publicado. `previo` lo guarda quien
            // edita (guardarExcepcional) justo antes de pisar los valores:
            // sin esa copia, descartar dejaria la edicion publicada, que es
            // exactamente lo contrario de descartar. Si no hay copia, al
            // menos se saca de la lista de cambios pendientes.
            lote.update(d.ref, { ...(datos.previo || {}), borrador: false, previo: null });
            devueltos++;
          }
        }
        if (borrados || devueltos) await lote.commit();

        functions.logger.info('Borrador descartado', { por: sesion.email, borrados, devueltos });
        return res.status(200).json({ ok: true, borrados, devueltos });
      }

      case 'bloquear': {
        const b = bloqueoSaneado(req.body);
        if (b.error) return res.status(400).json({ error: b.error });

        const ref = await _db.collection('agenda_bloqueos').add({
          ...b.bloqueo,
          // Nace en el borrador: no le saca horarios a nadie hasta publicar.
          borrador: true,
          creado: new Date().toISOString(),
        });
        functions.logger.info('Bloqueo creado en el borrador', {
          desde: b.bloqueo.desde, hasta: b.bloqueo.hasta, por: sesion.email,
        });
        return res.status(200).json({ ok: true, id: ref.id });
      }

      // Editar un bloqueo, con el mismo molde que `guardarExcepcional`.
      //
      // Antes solo se podia crear y borrar, asi que corregir una hora pedia
      // quitarlo y volver a cargarlo entero -- y entre las dos cosas el
      // horario quedaba abierto.
      case 'guardarBloqueo': {
        const id = sanitizeTexto(req.body?.id, 64);
        if (!id) return res.status(400).json({ error: 'falta_id' });
        const b = bloqueoSaneado(req.body);
        if (b.error) return res.status(400).json({ error: b.error });

        const ref = _db.collection('agenda_bloqueos').doc(id);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const antes = snap.data();

        // Un bloqueo ya publicado vuelve a estar en preparacion, y se guarda
        // como estaba para que descartar el borrador pueda devolverlo.
        const guardar = { ...b.bloqueo, borrador: true };
        if (antes.publicado && !antes.previo) {
          const { previo: _ignorado, borrador: _b, ...comoEstaba } = antes;
          guardar.previo = comoEstaba;
        }

        await ref.set(guardar, { merge: true });
        functions.logger.info('Bloqueo editado', { id, por: sesion.email });
        return res.status(200).json({ ok: true });
      }

      case 'desbloquear': {
        const id = sanitizeTexto(req.body?.id, 64);
        if (!id) return res.status(400).json({ error: 'falta_id' });
        await _db.collection('agenda_bloqueos').doc(id).delete();
        return res.status(200).json({ ok: true });
      }

      case 'cancelar': {
        const turnoId = sanitizeTexto(req.body?.turnoId, 64);
        const ref = _db.collection('agenda_turnos').doc(turnoId);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const t = snap.data();
        if (t.estado === 'reservado') {
          await borrarEventoDeTurno(t.eventId);
          await ref.set({ estado: 'cancelado', cancelado: new Date().toISOString(), canceladoPor: 'admin' }, { merge: true });
          if (t.pedidoId) {
            await _db.collection('agenda_pedidos').doc(t.pedidoId).set({ turnoId: null }, { merge: true });
            const pedido = await _db.collection('agenda_pedidos').doc(t.pedidoId).get();
            if (pedido.exists) {
              try {
                await avisarTurnoCancelado(pedido.data(), t.pedidoId, t.inicio.toMillis(), 'admin');
              } catch (e) {
                functions.logger.error('No se pudo avisar la cancelacion', e.message);
              }
            }
          }
        }
        functions.logger.info('Turno cancelado desde el panel', { turnoId, por: sesion.email });
        return res.status(200).json({ ok: true });
      }

      // ---------- Cargar un turno a mano ----------
      //
      // No existia: el unico camino para que el admin generara turnos era
      // crear una serie. Hacia falta para traer al sistema las consultas que
      // ya estaban agendadas, y para anotar a alguien que escribio por
      // WhatsApp sin pasar por la pagina.
      //
      // Va por reservarHorario y no por reservarParaPedido: ese arrastra la
      // planilla, y escribirSesionEnPlanilla tira si el pedido no vino del
      // formulario. El aviso, si corresponde, se manda aparte.
      case 'crearTurno': {
        const inicioMs = Date.parse(sanitizeTexto(req.body?.inicio, 40));
        if (!Number.isFinite(inicioMs)) return res.status(400).json({ error: 'horario_invalido' });
        const nombre = sanitizeTexto(req.body?.nombre, 200);
        if (!nombre) return res.status(400).json({ error: 'falta_nombre' });
        const email = sanitizeTexto(req.body?.email, 200).toLowerCase();
        if (email && !EMAIL_VALIDO.test(email)) return res.status(400).json({ error: 'email_invalido' });

        const tipo = motor.TIPOS_POR_DEFECTO[req.body?.tipo] ? req.body.tipo : motor.TIPO_POR_DEFECTO;
        const duracionCruda = Math.round(Number(req.body?.duracionMin));
        const sujeto = {
          nombre, email,
          telefono: sanitizeTexto(req.body?.telefono, 50),
          modalidad: req.body?.modalidad === 'Presencial' ? 'Presencial' : 'Online',
          tipo,
          duracionMin: Number.isFinite(duracionCruda) ? duracionCruda : null,
          // Un evento que ya existe en el calendario se adopta.
          eventId: sanitizeTexto(req.body?.eventId, 200) || null,
          superponer: req.body?.superponer === true,
        };

        // El pedido existe para que la persona pueda mover su turno despues y
        // para que se le pueda mandar el enlace personal. Un turno sin pedido
        // es un turno que nadie puede tocar mas que Seba.
        const pedidoRef = await _db.collection('agenda_pedidos').add({
          origen: 'panel',
          nombre, email,
          telefono: sujeto.telefono,
          modalidad: sujeto.modalidad,
          tipo,
          turnoId: null,
          creado: new Date().toISOString(),
          creadoPor: sesion.email,
        });

        const r = await reservarHorario({ ...sujeto, pedidoId: pedidoRef.id }, inicioMs, 'admin');
        if (r.error) {
          // Si no se pudo tomar, el pedido no queda dando vueltas.
          await pedidoRef.delete().catch(() => {});
          return res.status(r.status).json({ error: r.error });
        }

        // El aviso es opcional: la importacion de lo que ya estaba agendado no
        // tiene que mandarle un mail a nadie.
        if (req.body?.avisar === true && email) {
          try {
            await avisarTurnoReservado({ ...sujeto, email }, pedidoRef.id, inicioMs, r.finMs, r.turnoId, r.meet);
          } catch (e) {
            functions.logger.error('No se pudo avisar el turno cargado a mano', e.message);
          }
        }

        functions.logger.info('Turno cargado a mano', {
          turnoId: r.turnoId, por: sesion.email,
          superpuesto: sujeto.superponer, adoptado: Boolean(sujeto.eventId),
        });
        return res.status(200).json({ ok: true, turno: r.turno, pedidoId: pedidoRef.id });
      }

      case 'mover': {
        const turnoId = sanitizeTexto(req.body?.turnoId, 64);
        const inicioMs = Date.parse(sanitizeTexto(req.body?.inicio, 40));
        if (!Number.isFinite(inicioMs)) return res.status(400).json({ error: 'horario_invalido' });
        const snap = await _db.collection('agenda_turnos').doc(turnoId).get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const turno = snap.data();
        const pedidoId = turno.pedidoId;
        const pedidoSnap = pedidoId ? await _db.collection('agenda_pedidos').doc(pedidoId).get() : null;

        // Con pedido se mueve por el camino de siempre, que ademas actualiza
        // la planilla y avisa. Sin pedido -- un encuentro de una serie, o un
        // turno importado -- el sujeto se arma con lo que el propio turno ya
        // sabe de la persona. Antes esto contestaba 404 y dejaba sin mover,
        // desde el panel, justamente a los turnos que Seba mas mueve.
        const superponer = req.body?.superponer === true;
        const r = pedidoSnap && pedidoSnap.exists
          ? await reservarParaPedido({ ...pedidoSnap.data(), turnoId, superponer }, pedidoId, inicioMs, 'admin')
          : await reservarHorario({
            superponer,
            nombre: turno.nombre, email: turno.email, telefono: turno.telefono,
            modalidad: turno.modalidad, tipo: turno.tipo,
            duracionMin: turno.duracionMin || null,
            serieId: turno.serieId || null,
            ocurrencia: turno.ocurrencia || null,
            turnoAnterior: turnoId,
          }, inicioMs, 'admin');
        if (r.error) return res.status(r.status).json({ error: r.error });
        functions.logger.info('Turno movido desde el panel', { turnoId, nuevo: r.turno.id, por: sesion.email });
        return res.status(200).json({ ok: true, turno: r.turno });
      }

      // ---------- El calendario del panel ----------
      //
      // La foto de cada dia: lo que esta tomado, con el nombre de quien lo
      // tomo, y lo que esta libre para cada tipo. No hay logica nueva: es
      // llamar al motor una vez por tipo y juntarlo con los turnos.
      //
      // Mira el BORRADOR, igual que la vista previa: es la pantalla donde
      // Seba comprueba lo que esta configurando.
      case 'calendario': {
        const hoy = diaLocal(Date.now());
        let desde = fechaValida(req.body?.desde) ? req.body.desde : hoy;
        let hasta = fechaValida(req.body?.hasta) ? req.body.hasta : sumarDias(desde, 14);
        // Un tramo acotado: cada llamada le pregunta la ocupacion a Google
        // Calendar, y un rango largo es una consulta lenta y cara.
        if (hasta > sumarDias(desde, 45)) hasta = sumarDias(desde, 45);
        if (hasta < desde) hasta = desde;

        const deTurnos = {};
        const [config, bloqueos, excepcionales, seriesVigentes, ocupados, turnosSnap] = await Promise.all([
          leerConfigAgenda(MODO_BORRADOR),
          leerBloqueos(MODO_BORRADOR),
          leerExcepcionales(MODO_BORRADOR),
          leerSeriesVigentes(),
          ocupacionEntre(msDeHoraLocal(desde, '00:00'), msDeHoraLocal(hasta, '23:59'), deTurnos),
          _db.collection('agenda_turnos')
            .where('inicio', '>=', new Date(msDeHoraLocal(desde, '00:00')))
            .where('inicio', '<=', new Date(msDeHoraLocal(hasta, '23:59')))
            .get(),
        ]);

        // Sin anticipacion ni ventana: el panel muestra el dia completo, no
        // lo que el publico podria reservar hoy. Un hueco que existe pero que
        // nadie puede tomar porque faltan 40 horas sigue siendo un hueco que
        // Seba tiene que ver.
        const paraTipo = tipo => motor.horariosDe({
          config, tipo, desde, hasta, bloqueos, excepcionales, ocupados,
          series: seriesVigentes, reservas: soloReservas(ocupados),
          materializadas: deTurnos.materializadas,
          liberadas: deTurnos.liberadas,
          sinAnticipacion: true, topeDias: 400,
        });
        const sesiones = paraTipo('una-hora');
        const consultas = paraTipo('dos-horas');

        const dias = new Map();
        const dia = clave => {
          if (!dias.has(clave)) {
            dias.set(clave, {
              dia: clave, turnos: [], sesiones: [], consultas: [],
              guardados: [], extraordinarios: [], ocupado: [], habituales: [],
            });
          }
          return dias.get(clave);
        };
        for (let d = desde; d <= hasta; d = sumarDias(d, 1)) dia(d);

        for (const doc of turnosSnap.docs) {
          const t = doc.data();
          if (t.estado !== 'reservado') continue;
          const inicioMs = t.inicio.toMillis();
          dia(diaLocal(inicioMs)).turnos.push({
            id: doc.id,
            inicio: isoLocal(inicioMs),
            fin: isoLocal(t.fin.toMillis()),
            nombre: t.nombre || '', email: t.email || '',
            tipo: tipoDe(config, t.tipo).id,
            deSerie: Boolean(t.serieId),
            enCalendario: !!t.eventId,
          });
        }
        for (const iso of sesiones.slots) dia(iso.slice(0, 10)).sesiones.push(iso);
        for (const iso of consultas.slots) dia(iso.slice(0, 10)).consultas.push(iso);
        // Los dos tipos, no solo las consultas: un extraordinario que Seba
        // abrio para una sesion de una hora existe y hay que verlo. Tomandolo
        // solo de `consultas` no aparecia nunca en esta pantalla, que es
        // justo donde se comprueba lo que se acaba de configurar. El Set
        // dedupe los horarios que sirven para los dos.
        for (const iso of new Set([...consultas.excepcionales, ...sesiones.excepcionales])) {
          dia(iso.slice(0, 10)).extraordinarios.push(iso);
        }
        // Lo bloqueado para una sesion y no para una consulta es, en
        // castellano, un espacio guardado para consultas. Es la distincion
        // que Seba necesita ver con un color propio.
        for (const b of sesiones.bloqueados) dia(b.desde.slice(0, 10)).guardados.push(b);

        // Los espacios de los encuentros habituales, con el nombre de quien
        // los tiene. Van en su propia lista y NO entre lo ocupado: lo ocupado
        // es lo que esta en el calendario de Google, y un encuentro que
        // todavia no se materializo no esta ahi. Sin esta lista, un dia lleno
        // de encuentros habituales se veria igual que un dia sin franja -- o
        // sea vacio y sin explicacion -- que es exactamente el problema que
        // el bloque de aca abajo vino a resolver para Calendar.
        //
        // Salen de las sesiones y no de las consultas porque los tramos son
        // los mismos para los dos tipos: lo que cambia es con que aire se
        // miden, y para pintar da igual.
        for (const h of sesiones.series) dia(h.desde.slice(0, 10)).habituales.push(h);

        // Lo que ya tenes en Google Calendar.
        //
        // Sin esto el panel miente por omision: un dia con una franja abierta
        // y el calendario lleno se ve exactamente igual que un dia sin
        // franja, o sea vacio, y no hay forma de saber cual de las dos cosas
        // es. Costo una tarde: un espacio extraordinario abierto encima de
        // algo que ya estaba en el calendario no produce ni un horario, y la
        // pantalla no daba ninguna pista.
        //
        // Los turnos que dio el sitio ya estan en `turnos`, con su nombre, y
        // tambien estan en Calendar: se sacan para no contar dos veces lo
        // mismo.
        const propios = turnosSnap.docs
          .filter(d => d.data().estado === 'reservado')
          .map(d => [d.data().inicio.toMillis(), d.data().fin.toMillis()]);
        for (const [desdeMs, hastaMs] of ocupados) {
          if (propios.some(([a, b]) => desdeMs >= a && hastaMs <= b)) continue;
          // Un intervalo puede cruzar la medianoche, asi que se reparte por
          // dia y cada pedazo se recorta a su dia.
          for (let d = diaLocal(desdeMs); d <= diaLocal(hastaMs - 1) && d <= hasta; d = sumarDias(d, 1)) {
            if (d < desde) continue;
            const arranca = Math.max(desdeMs, msDeHoraLocal(d, '00:00'));
            const termina = Math.min(hastaMs, msDeHoraLocal(d, '00:00') + 86400000);
            if (termina <= arranca) continue;
            dia(d).ocupado.push({
              desde: isoLocal(arranca),
              hasta: isoLocal(termina),
              diaEntero: termina - arranca >= 86400000 - 60000,
            });
          }
        }

        return res.status(200).json({
          ok: true, desde, hasta, zona: AGENDA_ZONA,
          dias: [...dias.values()].sort((a, b) => a.dia.localeCompare(b.dia)),
        });
      }

      // ---------- Las sesiones quincenales ----------

      case 'series': {
        const desde = new Date(Date.now() - 2 * 3600000);
        // Una sola consulta para todas las series, por rango de fecha, y
        // despues se agrupan por serieId en memoria. Antes era una consulta
        // por serie -- quince viajes a Firestore para pintar una lista -- y
        // ademas cada una pedia un indice compuesto que no existia.
        const [snap, config, turnosSnap] = await Promise.all([
          _db.collection('agenda_series').orderBy('nombre').get(),
          leerConfigAgenda(),
          _db.collection('agenda_turnos').where('inicio', '>=', desde).get(),
        ]);

        const porSerie = new Map();
        for (const d of turnosSnap.docs) {
          const t = d.data();
          if (t.estado !== 'reservado' || !t.serieId) continue;
          if (!porSerie.has(t.serieId)) porSerie.set(t.serieId, []);
          porSerie.get(t.serieId).push({ id: d.id, ...t });
        }

        const series = [];
        for (const doc of snap.docs) {
          const s = { id: doc.id, ...doc.data() };
          const turnos = porSerie.get(doc.id) || [];
          series.push({
            id: s.id,
            nombre: s.nombre || '', email: s.email || '',
            telefono: s.telefono || '', modalidad: s.modalidad || '',
            diaSemana: s.diaSemana, hora: s.hora,
            ancla: s.ancla, estado: s.estado || 'activa',
            hasta: s.hasta || null,
            frecuencia: s.frecuencia || 'quincenal',
            tipo: s.tipo || 'una-hora',
            duracionMin: s.duracionMin || null,
            // La reunion de Meet de esa persona, que es la misma en todos sus
            // encuentros. El panel la muestra al lado del enlace personal.
            meet: s.meet || null,
            recurrenciaExterna: s.recurrenciaExterna || null,
            notificaciones: s.notificaciones || { cambios: true, recordatorio: true },
            conflictos: s.conflictos || [],
            encuentros: turnos
              .map(t => turnoParaPersona(t, config))
              .sort((a, b) => a.inicio.localeCompare(b.inicio)),
          });
        }
        return res.status(200).json({ ok: true, series });
      }

      case 'crearSerie': {
        const s = serieSaneada(req.body?.serie);
        if (s.error) return res.status(400).json({ error: s.error });

        // El id del evento repetido que Seba ya tenia en su calendario, si
        // esta serie viene de ahi. Se guarda para poder cortarlo despues: es
        // lo unico que permite distinguir "el calendario lo maneja la
        // repeticion vieja" de "lo maneja el sistema".
        const recurrenciaExterna = sanitizeTexto(req.body?.recurrenciaExterna, 200) || null;

        // Importar dos veces no duplica a nadie. Sin esto, apretar Importar de
        // nuevo creaba una segunda serie por persona, cada una reservando el
        // mismo horario: el panel mostraria a todos dos veces y el calendario
        // se llenaria de encuentros repetidos al adoptarlas.
        if (recurrenciaExterna) {
          const ya = await _db.collection('agenda_series')
            .where('recurrenciaExterna', '==', recurrenciaExterna)
            .limit(1)
            .get();
          if (!ya.empty) {
            return res.status(200).json({ ok: true, id: ya.docs[0].id, yaEstaba: true, creados: [], conflictos: [] });
          }
        }

        const ref = await _db.collection('agenda_series').add({
          ...s.serie,
          recurrenciaExterna,
          conflictos: [],
          creado: new Date().toISOString(),
          creadoPor: sesion.email,
        });

        // Sin materializar, la serie ya protege su horario: el motor no lo
        // ofrece a nadie. Es lo que hace falta al importar, porque los
        // encuentros ya estan en el calendario y crearlos nuevo los
        // duplicaria. Se adoptan despues, de a una.
        if (recurrenciaExterna || req.body?.sinMaterializar === true) {
          functions.logger.info('Serie creada sin materializar', { serieId: ref.id, por: sesion.email });
          return res.status(200).json({ ok: true, id: ref.id, creados: [], conflictos: [], sinMaterializar: true });
        }

        // Y se toman sus encuentros en el acto: una serie que existe pero no
        // ocupa nada es una serie que no sirve para nada.
        const r = await extenderSerie({ id: ref.id, ...s.serie });
        functions.logger.info('Serie creada', {
          serieId: ref.id, por: sesion.email,
          creados: r.creados.length, conflictos: r.conflictos.length,
        });
        return res.status(200).json({ ok: true, id: ref.id, ...r });
      }

      case 'guardarSerie': {
        const id = sanitizeTexto(req.body?.id, 64);
        if (!id) return res.status(400).json({ error: 'falta_id' });

        const ref = _db.collection('agenda_series').doc(id);
        const antes = await ref.get();
        if (!antes.exists) return res.status(404).json({ error: 'no_existe' });
        const viejo = antes.data();

        // Se sanea CONTRA lo guardado: lo que el formulario no manda se
        // conserva en lugar de volver al default.
        const s = serieSaneada(req.body?.serie, viejo);
        if (s.error) return res.status(400).json({ error: s.error });

        // Que cambio de lo que define CUANDO y CUANTO dura un encuentro. Los
        // datos de contacto no cuentan: cambiar un mail no tiene por que
        // mover nada.
        const mudanza = ['diaSemana', 'hora', 'duracionMin', 'frecuencia', 'ancla', 'tipo']
          .filter(c => String(viejo[c] ?? '') !== String(s.serie[c] ?? ''));

        await ref.set(s.serie, { merge: true });
        functions.logger.info('Serie guardada', { serieId: id, por: sesion.email, mudanza });

        // Los encuentros ya tomados no se mueven solos. Un encuentro
        // agendado es algo que la persona ya tiene anotado, asi que
        // reacomodarlo es una decision y no un efecto secundario de corregir
        // un dato. Se avisa que quedaron en el horario viejo y el panel
        // ofrece rehacerlos.
        if (!mudanza.length || req.body?.rehacer !== true) {
          return res.status(200).json({ ok: true, mudanza, enElHorarioViejo: mudanza.length > 0 });
        }

        // Rehacer: se cancelan los encuentros futuros (con su evento) y se
        // vuelven a tomar con los datos nuevos. Los pasados no se tocan: son
        // historia.
        const turnos = await _db.collection('agenda_turnos').where('serieId', '==', id).get();
        const ahora = Date.now();
        let deshechos = 0;
        for (const d of turnos.docs) {
          const t = d.data();
          if (t.estado !== 'reservado' || t.inicio.toMillis() < ahora) continue;
          await borrarEventoDeTurno(t.eventId);
          await d.ref.set({
            estado: 'cancelado',
            cancelado: new Date().toISOString(),
            canceladoPor: 'serie-rehecha',
          }, { merge: true });
          deshechos++;
        }

        const r = await extenderSerie({ id, ...s.serie });
        functions.logger.info('Encuentros rehechos', {
          serieId: id, por: sesion.email, deshechos,
          creados: r.creados.length, conflictos: r.conflictos.length,
        });
        return res.status(200).json({ ok: true, mudanza, deshechos, ...r });
      }

      // Borrar a alguien no es borrar su documento: es sacarle los encuentros
      // de encima. Si solo se borrara la serie, sus turnos futuros quedarian
      // en el calendario y en la agenda sin nadie que los pueda mover, porque
      // la serie a la que apuntan ya no existe.
      case 'borrarSerie': {
        const id = sanitizeTexto(req.body?.id, 64);
        if (!id) return res.status(400).json({ error: 'falta_id' });
        const snap = await _db.collection('agenda_series').doc(id).get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });

        const turnos = await _db.collection('agenda_turnos').where('serieId', '==', id).get();
        const ahora = Date.now();
        let cancelados = 0;
        for (const d of turnos.docs) {
          const t = d.data();
          if (t.estado !== 'reservado' || t.inicio.toMillis() < ahora) continue;
          // En fila: cada uno es un borrado contra la API de Calendar.
          await borrarEventoDeTurno(t.eventId);
          await d.ref.set({
            estado: 'cancelado',
            cancelado: new Date().toISOString(),
            canceladoPor: 'serie-borrada',
          }, { merge: true });
          cancelados++;
        }

        // Los enlaces de esa persona dejan de servir: el espacio ya no es
        // suyo, y un enlace vivo que no lleva a nada es peor que ninguno.
        const accesos = await _db.collection('agenda_accesos').where('serieId', '==', id).get();
        if (!accesos.empty) {
          const lote = _db.batch();
          for (const d of accesos.docs) lote.update(d.ref, { revocado: true });
          await lote.commit();
        }

        await snap.ref.delete();
        functions.logger.info('Serie borrada', {
          serieId: id, cancelados, accesos: accesos.size, por: sesion.email,
        });
        return res.status(200).json({ ok: true, cancelados });
      }

      // ---------- Pasar al sistema una serie importada ----------
      //
      // Una serie importada protege su horario pero su calendario lo sigue
      // manejando la repeticion vieja. Adoptarla es el paso que cambia eso:
      // se corta la repeticion y el sistema empieza a crear un evento por
      // encuentro, con su Meet y con la invitacion a la persona.
      //
      // De a una, nunca en tanda: es el unico paso que modifica el calendario
      // de Seba.
      case 'adoptarSerie': {
        const id = sanitizeTexto(req.body?.id, 64);
        const snap = await _db.collection('agenda_series').doc(id).get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const serie = { id: snap.id, ...snap.data() };

        // Primero se comprueba que los encuentros se puedan tomar, y solo
        // despues se corta la repeticion.
        //
        // Al reves -- cortar y despues materializar -- un conflicto dejaba a
        // la persona SIN NADA: su repeticion vieja cortada y sus encuentros
        // nuevos sin crear. Paso con Andrea, que quedo con cuatro jueves
        // vacios en el calendario. Un paso que puede fallar no puede ir
        // despues del paso que destruye.
        const prueba = await ensayarSerie({ ...serie, recurrenciaExterna: null }, serie.recurrenciaExterna || null);
        if (prueba.conflictos.length && req.body?.igual !== true) {
          return res.status(409).json({
            error: 'horarios_ocupados',
            conflictos: prueba.conflictos,
            // Nada se toco: la repeticion sigue viva y la persona conserva
            // sus encuentros.
            intacto: true,
          });
        }

        let corte = { cortada: false, motivo: 'sin_recurrencia_externa' };
        if (serie.recurrenciaExterna) {
          try {
            corte = await cortarRecurrencia(serie.recurrenciaExterna);
          } catch (e) {
            // Si no se pudo cortar, no se materializa: el calendario quedaria
            // con cada encuentro dos veces y limpiarlo es a mano.
            functions.logger.error('No se pudo cortar la recurrencia vieja', { id, error: e.message });
            return res.status(502).json({ error: 'no_se_pudo_cortar', detalle: e.message });
          }
        }

        // Recien ahora deja de tener dueno externo, y el trabajo diario la
        // empieza a estirar como a cualquier otra.
        await snap.ref.set({ recurrenciaExterna: null, adoptada: new Date().toISOString() }, { merge: true });
        const r = await extenderSerie({ ...serie, recurrenciaExterna: null });

        functions.logger.info('Serie adoptada', {
          serieId: id, por: sesion.email, cortada: corte.cortada,
          creados: r.creados.length, conflictos: r.conflictos.length,
        });
        return res.status(200).json({ ok: true, corte, ...r });
      }

      // Rearmar los espacios libres del calendario sin esperar al barrido de
      // las 6:40. Hace falta justamente despues de cambiar las franjas, que
      // es cuando lo publicado deja de ser cierto.
      case 'espaciosLibres': {
        const r = await publicarEspaciosLibres();
        functions.logger.info('Espacios libres rearmados a mano', { por: sesion.email, ...r });
        return res.status(200).json({ ok: true, ...r });
      }

      case 'extenderSerie': {
        const id = sanitizeTexto(req.body?.id, 64);
        const snap = await _db.collection('agenda_series').doc(id).get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const r = await extenderSerie({ id: snap.id, ...snap.data() });
        return res.status(200).json({ ok: true, ...r });
      }

      // ---------- Los enlaces de acceso ----------

      case 'enlace': {
        const serieId = sanitizeTexto(req.body?.serieId, 64) || null;
        const pedidoId = sanitizeTexto(req.body?.pedidoId, 64) || null;
        if (!serieId && !pedidoId) return res.status(400).json({ error: 'falta_destino' });

        const snap = serieId
          ? await _db.collection('agenda_series').doc(serieId).get()
          : await _db.collection('agenda_pedidos').doc(pedidoId).get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const duena = snap.data();
        if (!duena.email) return res.status(400).json({ error: 'sin_email' });

        const acceso = await crearAcceso({
          email: duena.email, nombre: duena.nombre || '', serieId, pedidoId,
        });

        // El enlace queda guardado en la serie para que el evento del
        // calendario de cada encuentro lo lleve.
        if (serieId) {
          await _db.collection('agenda_series').doc(serieId).set({ enlace: acceso.url }, { merge: true });
        }

        if (req.body?.mandar === true) {
          await mandarEnlacePersonal(duena, acceso.url, Boolean(serieId));
        }

        functions.logger.info('Enlace de acceso creado', {
          serieId, pedidoId, mandado: req.body?.mandar === true, por: sesion.email,
        });
        // El token en claro vuelve una sola vez, para que Seba lo pueda
        // copiar. No queda guardado en ningun lado.
        return res.status(200).json({ ok: true, url: acceso.url, vence: acceso.vence });
      }

      case 'accesos': {
        const serieId = sanitizeTexto(req.body?.serieId, 64);
        if (!serieId) return res.status(400).json({ error: 'falta_destino' });
        const snap = await _db.collection('agenda_accesos').where('serieId', '==', serieId).get();
        // Sin el token, que no existe mas: lo que se puede ver es cuando se
        // creo, cuantas veces se uso y si sigue vivo.
        return res.status(200).json({
          ok: true,
          accesos: snap.docs.map(d => ({
            hash: d.id,
            creado: d.data().creado,
            vence: d.data().vence,
            revocado: d.data().revocado === true,
            usos: d.data().usos || 0,
            ultimoUso: d.data().ultimoUso || null,
          })).sort((a, b) => String(b.creado).localeCompare(String(a.creado))),
        });
      }

      case 'revocarAcceso': {
        const hash = sanitizeTexto(req.body?.hash, 80);
        if (!/^[0-9a-f]{64}$/.test(hash)) return res.status(400).json({ error: 'falta_hash' });
        await _db.collection('agenda_accesos').doc(hash).set({
          revocado: true, revocadoEl: new Date().toISOString(), revocadoPor: sesion.email,
        }, { merge: true });
        functions.logger.info('Enlace de acceso revocado', { por: sesion.email });
        return res.status(200).json({ ok: true });
      }

      // ---------- Horarios excepcionales ----------

      case 'excepcional': {
        const e = excepcionalSaneado(req.body?.excepcional);
        if (e.error) return res.status(400).json({ error: e.error });
        const ref = await _db.collection('agenda_excepcionales').add({
          ...e.excepcional,
          borrador: true,
          creado: new Date().toISOString(),
        });
        return res.status(200).json({ ok: true, id: ref.id });
      }

      // Editar uno que ya existe, en vez de borrarlo y volver a escribirlo.
      // Es el espejo de guardarSerie, y el saneado emite todas las claves
      // justamente para que un merge no deje mitad de una forma y mitad de la
      // otra.
      case 'guardarExcepcional': {
        const id = sanitizeTexto(req.body?.id, 64);
        if (!id) return res.status(400).json({ error: 'falta_id' });
        const e = excepcionalSaneado(req.body?.excepcional);
        if (e.error) return res.status(400).json({ error: e.error });

        const ref = _db.collection('agenda_excepcionales').doc(id);
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'no_existe' });
        const antes = snap.data();

        // Un extra ya publicado vuelve a estar en preparacion, y se guarda
        // como estaba para que descartar el borrador pueda devolverlo. Sin esa
        // copia, descartar dejaria la edicion publicada, que es lo contrario
        // de descartar.
        const guardar = { ...e.excepcional, borrador: true };
        if (antes.publicado && !antes.previo) {
          const { previo: _ignorado, borrador: _b, ...comoEstaba } = antes;
          guardar.previo = comoEstaba;
        }

        await ref.set(guardar, { merge: true });
        functions.logger.info('Horario excepcional editado', { id, por: sesion.email });
        return res.status(200).json({ ok: true });
      }

      case 'quitarExcepcional': {
        const id = sanitizeTexto(req.body?.id, 64);
        if (!id) return res.status(400).json({ error: 'falta_id' });
        await _db.collection('agenda_excepcionales').doc(id).delete();
        return res.status(200).json({ ok: true });
      }

      case 'excepcionales': {
        // El borrador, igual que `listar` y que el calendario: el panel es
        // donde se configura, y un extraordinario recien creado nace con
        // `borrador: true`. Leyendo lo publicado no aparecería nunca.
        return res.status(200).json({ ok: true, excepcionales: await leerExcepcionales(MODO_BORRADOR) });
      }

      default:
        return res.status(400).json({ error: 'accion_desconocida' });
    }
  } catch (error) {
    if (error.message === 'calendar_no_disponible') {
      return res.status(503).json({ error: 'calendar_no_disponible' });
    }
    functions.logger.error('Error en adminAgenda:', error.message, { accion });
    return res.status(500).json({ error: 'fallo' });
  }
});

// =======================================================================
// mantenerDespierto: el arranque en frio, sin pagarlo
//
// Las 33 functions viven en un solo index.js, asi que cada una carga 425
// archivos al arrancar. Medido en produccion: 4,0 s en frio contra 0,35 s en
// caliente. O sea que el arranque en frio es el 90% de lo que todavia espera
// quien manda un formulario -- y no es trabajo nuestro, es Google levantando
// el contenedor antes de que nuestro codigo exista.
//
// Esto le pega un OPTIONS a los tres endpoints donde alguien espera del otro
// lado. El OPTIONS entra por setCors, contesta 204 y se va: levanta la
// instancia sin hacer nada de trabajo, sin tocar Firestore y sin pagar nada
// (cada ping es una decima de segundo, muy abajo del nivel gratuito).
//
// Un solo trabajo de Cloud Scheduler para los tres. Si en lugar de esto se
// usara un trabajo por endpoint, se gastarian los 3 gratis que regala
// Scheduler y no quedaria ninguno para otra cosa.
//
// Lo que esto NO es: una garantia. Google puede apagar la instancia igual, y
// mantiene UNA: si dos personas envian el formulario al mismo tiempo, la
// segunda arranca en frio. La alternativa que si lo garantiza es
// minInstances, que son entre USD 1,50 y 4,20 por mes segun cuantos
// endpoints y con cuanta memoria. Por eso esto loguea cuanto tardo cada
// ping: son los numeros con los que decidir si vale la pena pagar.
// =======================================================================
const DESPERTAR = ['registrarInscripcion', 'suscribir', 'reservarTurno', 'miAgenda'];

exports.mantenerDespierto = onSchedule({
  // De 8 de la manana a medianoche, hora de Argentina. De madrugada nadie se
  // inscribe y quien lo haga paga los 4 segundos: no vale tenerlo prendido.
  schedule: '*/5 8-23 * * *',
  timeZone: 'America/Argentina/Cordoba',
  region: 'us-central1',
  memory: '256MiB',
  timeoutSeconds: 60,
  retryCount: 0,
}, async () => {
  const proyecto = process.env.GCLOUD_PROJECT || 'sebabru-e5563';
  const base = `https://us-central1-${proyecto}.cloudfunctions.net`;

  const resultados = await Promise.all(DESPERTAR.map(async (nombre) => {
    const t0 = Date.now();
    try {
      const r = await fetch(`${base}/${nombre}`, {
        method: 'OPTIONS',
        headers: {
          // Un preflight como el que manda el browser: sin un Origin de la
          // lista, setCors no devuelve la cabecera y el OPTIONS no sirve de
          // ensayo de lo que va a pasar de verdad.
          Origin: 'https://sebabru.com',
          'Access-Control-Request-Method': 'POST',
        },
      });
      return { nombre, estado: r.status, ms: Date.now() - t0 };
    } catch (error) {
      return { nombre, error: error.message, ms: Date.now() - t0 };
    }
  }));

  // Un ping de ~4000 ms es una instancia que se habia apagado; uno de ~300 ms
  // es una que seguia prendida. Es la medicion que dice si hace falta pagar
  // minInstances o no.
  functions.logger.info('Instancias despertadas', { resultados });
});

// =======================================================
// Titulos de egreso
//
// Hasta noviembre de 2026 los certificados se hacian a mano en una
// herramienta de diseno, se exportaban aplanados (imagenes, sin texto), se
// commiteaban en functions/certificados/ y se repartian a mano: el archivo,
// una linea en la herramienta de admin y un doc en Firestore, los tres
// sincronizados a pulso. Con una cohorte entera egresando eso no cierra.
//
// Ahora el titulo lo emite la persona desde /escuela/certificados/ con su
// sesion de la escuela: completa como va escrito su nombre y su DNI, lo ve
// en una vista previa, confirma, y el PDF se genera solo, se le descarga en
// el momento y le llega por mail.
//
// Tres decisiones que explican la forma del codigo:
//
//  1. El PDF NO se guarda en ninguna parte. Es deterministico a partir del
//     registro de Firestore, asi que se regenera igual siempre. Eso evita
//     Cloud Storage, evita meter un blob en un doc de Firestore (tope de
//     1 MiB) y, sobre todo, evita que un PDF con el DNI impreso quede en
//     reposo en una URL.
//  2. emitirTitulo es liviano a proposito: valida, numera, registra y
//     encola. Puppeteer necesita 2 GiB y diez segundos, y la instancia de un
//     onRequest v1 se congela despues del res.send(); por eso el PDF del
//     mail lo arma el trigger enviarTitulo, con su propia cola, igual que la
//     carta natal de las inscripciones.
//  3. El numero de certificado es lo que hace valido al titulo, no el PDF.
//     La hoja imprimible es publica, asi que cualquiera puede armarse un
//     fragmento y ver un titulo inventado en pantalla (pasa lo mismo con
//     /cartas/). Lo que no puede falsificar es el numero: la pagina publica
//     /titulo/ confirma contra Firestore quien es cada uno.
// =======================================================

// Las formaciones que entregan titulo. Sumar una el ano que viene es sumar
// una entrada aca y nada mas.
//
//   curso  : el nombre que se imprime ("Ha completado el curso ...")
//   titulo : el rol que se acredita. A proposito en una forma que no marca
//            genero: el mismo PDF sirve para todo el mundo.
//   anio   : la cohorte. Tambien numera: SB-2026-0001.
//   cursosHabilitantes: que aulas de usuarios/{email}.cursos dan derecho.
//            Esta separado del id de la formacion porque un titulo puede
//            venir de mas de un aula, o de un aula con otro slug.
// Los dos tramos que repiten casi todos los seminarios. Viven aca y no
// copiados en cada entrada para que no se vayan separando con el tiempo: si
// hay que cambiar una coma, se cambia en un solo lugar.
const APERTURA_SEMINARIO = 'Ha cursado exitosamente el seminario de';
const CIERRE_INCLUIR = 'Así, ha adquirido conocimientos profundos para incluir '
  + 'en su lectura e interpretación astrológica';

// "en la Escuela de Astrología de Seba Bru; que se compone de un total de 10
// horas de cursada." El `extra` es para el titulo intermedio, que ademas de
// las horas lleva los trabajos practicos.
function horasDeCursada(horas, extra = '') {
  return ` en la Escuela de Astrología de Seba Bru; que se compone de un total `
    + `de ${horas} horas de cursada${extra}.`;
}

const FORMACIONES_TITULO = {
  // La formacion entera, cuatro anos. Quien esta en las aulas del ultimo ano
  // (escucha astrologica y linaje y genealogia) ya la termino: son las dos
  // materias con las que se cierra, asi que tenerlas es la prueba.
  //
  // Ojo con 'linaje26' y no 'linaje': el segundo es el curso suelto de la
  // formacion abierta, que cualquiera compra. Son dos cosas distintas con
  // nombre parecido, como lunanegra/lilith y pluton/pluton26.
  formacion: {
    plantilla: 'formacion',
    curso: 'Formación en Astrología (4 años)',
    titulo: { f: 'Astróloga', m: 'Astrólogo', x: 'Astrólogx' },
    anio: 2026,
    cursosHabilitantes: ['escucha', 'linaje26'],
    abierta: true,
    prefijoNumero: '4-1122',
  },

  // ---------- Los seminarios ----------
  //
  // Todos usan la plantilla 'seminario', que no tiene el texto escrito en la
  // hoja: lo arma con los tres tramos de `cuerpo` alrededor de la italica.
  // Es asi porque los ocho textos que paso Seba no son un molde con huecos:
  // cambia la apertura (el seminario de / la formacion en / el curso de) y
  // cuatro de ellos tienen un cierre propio.
  //
  // El bloque grande del final va en `titulo`. En los seminarios no es un rol
  // sino el tema que se acredita, asi que es un string y no pide pronombres;
  // la unica excepcion es `lectura`, donde si es un rol.
  //
  // Cada uno numera su propia serie: los nueve prefijos son distintos y la
  // clave del contador es `<prefijo>-<anio>`.

  lunanegra: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'Luna Negra: Lilith en la Carta Natal',
    cuerpo: {
      antes: APERTURA_SEMINARIO,
      medio: horasDeCursada(10),
      // "a la" y no "a": es la unica que lleva articulo.
      cierre: `${CIERRE_INCLUIR} a la`,
    },
    titulo: 'LUNA NEGRA',
    anio: 2026,
    // La version on demand acredita lo mismo que la cursada regular.
    cursosHabilitantes: ['lunanegra', 'lilith'],
    abierta: true,
    prefijoNumero: '3-1133',
  },

  pluton: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'Plutón y los Nodos Lunares',
    cuerpo: {
      antes: APERTURA_SEMINARIO,
      medio: horasDeCursada(18),
      cierre: `${CIERRE_INCLUIR} a`,
    },
    titulo: 'Plutón y los Nodos Lunares',
    anio: 2026,
    cursosHabilitantes: ['pluton', 'pluton26'],
    abierta: true,
    prefijoNumero: '3-1122',
  },

  // El aula se llama "Neptuno, Urano y Quiron", pero el seminario se titula
  // "El camino de la singularidad" y lo que acredita son los tres planetas,
  // en ese orden. No es un error de tipeo.
  quiron: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'El camino de la singularidad',
    cuerpo: {
      antes: APERTURA_SEMINARIO,
      medio: horasDeCursada(18),
      cierre: `${CIERRE_INCLUIR} a`,
    },
    titulo: 'Neptuno, Quirón y Urano',
    anio: 2026,
    cursosHabilitantes: ['quiron'],
    abierta: true,
    prefijoNumero: '2-1144',
  },

  escucha: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'Escucha Astrológica',
    cuerpo: {
      antes: APERTURA_SEMINARIO,
      medio: horasDeCursada(18),
      // Cierre propio: este seminario no suma un tema a la lectura, suma una
      // forma de acompanar.
      cierre: 'Así, ha adquirido herramientas para acompañar de una forma más '
        + 'precisa a sus consultantes y ha enriquecido su',
    },
    titulo: 'ESCUCHA ASTROLÓGICA',
    anio: 2026,
    cursosHabilitantes: ['escucha'],
    abierta: true,
    prefijoNumero: '3-1144',
  },

  saturnoluna: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'Saturno, Luna y las defensas emocionales',
    cuerpo: {
      antes: APERTURA_SEMINARIO,
      medio: horasDeCursada(18),
      cierre: `${CIERRE_INCLUIR} a`,
    },
    titulo: 'Saturno y la Luna',
    anio: 2026,
    cursosHabilitantes: ['saturnoluna'],
    abierta: true,
    prefijoNumero: '2-1133',
  },

  // Ojo: lo habilitan 'linaje26' (cursada regular) y 'linaje' (la abierta).
  // El id de la formacion es 'linaje' a secas y no coincide con el aula
  // regular: por eso cursosHabilitantes esta escrito entero.
  linaje: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'Linaje y genealogía a través de las casas',
    cuerpo: {
      antes: APERTURA_SEMINARIO,
      medio: horasDeCursada(18),
      cierre: `${CIERRE_INCLUIR} la capacidad de analizar y comprender con más `
        + 'profundidad en las cartas de sus consultantes su',
    },
    titulo: 'Linaje, Clan y Genealogía',
    anio: 2026,
    cursosHabilitantes: ['linaje26', 'linaje'],
    abierta: true,
    prefijoNumero: '3-1155',
  },

  revo: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Seminario',
    curso: 'Revoluciones Solares',
    cuerpo: {
      antes: 'Ha concluido exitosamente el curso de',
      medio: horasDeCursada(12),
      cierre: `${CIERRE_INCLUIR} las`,
    },
    titulo: 'Revoluciones Solares',
    anio: 2026,
    cursosHabilitantes: ['revo'],
    abierta: true,
    prefijoNumero: '4-1133',
  },

  // El titulo intermedio. Es el unico de los nuevos que acredita un rol, asi
  // que marca genero y el formulario pregunta los pronombres. Tambien es el
  // unico que sigue diciendo "Certificado de Formacion" arriba.
  //
  // Antes estaba cerrado (abierta: false) porque sus cuatro egresadxs ya
  // tenian el certificado viejo hecho a mano. Ahora se abre: van a ver las
  // dos cosas, el certificado anterior y este, y la pagina las distingue.
  lectura: {
    plantilla: 'seminario',
    encabezado: 'Certificado de Formación',
    curso: 'Lectura e interpretación de Cartas Natales',
    cuerpo: {
      antes: 'Ha cursado exitosamente la formación en',
      // El unico que dice 'dictada por' y no 'en': asi lo escribio Seba, y
      // es lo que pide la apertura ('la formacion en <nombre>, dictada por').
      medio: ', dictada por la Escuela de Astrología de Seba Bru; que se compone '
        + 'de un total de 28 horas de cursada y una serie de trabajos prácticos.',
      cierre: 'Así, ha adquirido conocimientos profundos para concluir su '
        + 'primer trayecto en su formación como',
    },
    titulo: { f: 'Astróloga', m: 'Astrólogo', x: 'Astrólogx' },
    anio: 2026,
    cursosHabilitantes: ['lectura'],
    abierta: true,
    prefijoNumero: '2-1122',
  },
};

// El numero de certificado: 4-1122-2601. El prefijo lo fija cada formacion,
// despues van los dos ultimos digitos del ano y un correlativo de dos
// digitos que arranca en 01.
//
// Son dos digitos, o sea hasta 99 por formacion y por ano. Si alguna vez se
// pasa, el contador lo deja en 100 y el numero sale de cinco digitos en vez
// de romperse; para esa escala habria que repensar el formato igual.
function numeroDeTitulo(formacion, siguiente) {
  const ano = String(formacion.anio).slice(-2);
  return `${formacion.prefijoNumero}-${ano}${String(siguiente).padStart(2, '0')}`;
}

// La clave del contador. Lleva el prefijo ademas del ano porque cada
// formacion numera por su cuenta: el 4-1122-2601 y el de un curso suelto no
// comparten la serie.
function claveContadorTitulo(formacion) {
  return `${formacion.prefijoNumero}-${formacion.anio}`;
}

// El interruptor para cerrar la emision cuando las ocho personas terminaron
// de hacer su titulo. Cierra SOLO el camino del aula: el padron
// (titulos_habilitados) sigue funcionando, para poder dejar pasar a quien
// llegue tarde sin reabrirlo para todo el mundo.
function emisionAbierta(formacion) { return formacion.abierta !== false; }

// El rol que se acredita. Algunos titulos marcan genero y otros no:
// "Astróloga / Astrólogo / Astrólogx" cambia con los pronombres de cada
// persona, "Intérprete de Cartas Natales" es el mismo para todo el mundo. Si
// la formacion define un solo texto, los pronombres no se usan.
const PRONOMBRES_TITULO = { f: 'femenino', m: 'masculino', x: 'neutro' };

function tituloPara(formacion, pronombre) {
  if (typeof formacion.titulo === 'string') return formacion.titulo;
  return formacion.titulo[pronombre] || formacion.titulo.x;
}

// Si el titulo no marca genero, el formulario no pregunta los pronombres:
// no hay por que pedir un dato que no cambia nada.
function pidePronombre(formacion) { return typeof formacion.titulo !== 'string'; }

const MESES_TITULO = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

// 'YYYY-MM-DD' -> '14 de noviembre de 2026', que es como va en el diploma.
function fechaLargaTitulo(fechaISO) {
  const [a, m, d] = String(fechaISO || '').split('-');
  const mes = MESES_TITULO[Number(m) - 1];
  if (!a || !mes || !d) return String(fechaISO || '');
  return `${Number(d)} de ${mes} de ${a}`;
}

// Un titulo por persona y por formacion, con id derivado: emitir dos veces
// no genera dos titulos, corrige el que ya hay.
function idDeTitulo(email, curso) {
  return `${email}__${curso}`.replace(/[^a-zA-Z0-9_.@-]/g, '_').slice(0, 300);
}

// El codigo que acompana al numero en la URL de verificacion. Sin el, los
// numeros son correlativos y cualquiera podria barrer el padron de
// egresadxs probando SB-2026-0001, 0002, 0003. Mismo criterio que
// tokenDeAgenda y tokenDeBaja.
// El largo es de la auditoria del 28/11/2026, y el detalle importa.
//
// Hasta ese dia el codigo se truncaba a 8 hex, o sea 32 bits, sobre un numero
// correlativo y adivinable. Con el tope de pedidos evadible -- lo era, porque
// la clave salia de un x-forwarded-for que elige quien pega -- eso se podia
// barrer, y lo que se filtraba era nombre, curso y ano de cada egresadx.
//
// Ahora se emiten de 16 hex (64 bits). Pero los de 8 TIENEN que seguir
// valiendo: estan impresos en el QR de los PDF ya entregados, y un diploma
// cuyo codigo deja de verificar es un diploma roto. Por eso hay dos largos y
// verificarTitulo prueba el que le llega. El dia que no quede ningun PDF
// viejo circulando se puede borrar el de 8.
const TITULO_CODIGO_LARGO = 16;
const TITULO_CODIGO_LARGO_VIEJO = 8;

function codigoDeTitulo(numero, largo = TITULO_CODIGO_LARGO) {
  const secreto = process.env.TITULO_SECRET;
  if (!secreto) {
    functions.logger.error('TITULO_SECRET no configurado: los titulos se emiten sin codigo de verificacion.');
    return null;
  }
  return crypto.createHmac('sha256', secreto).update(`titulo:${numero}`).digest('hex').slice(0, largo);
}

// Compara contra los dos largos, siempre en tiempo constante.
function codigoDeTituloVale(numero, codigo) {
  const largos = [TITULO_CODIGO_LARGO, TITULO_CODIGO_LARGO_VIEJO];
  let vale = false;
  for (const largo of largos) {
    if (codigo.length !== largo) continue;
    const esperado = codigoDeTitulo(numero, largo);
    if (!esperado) return null; // sin secreto: no se puede verificar
    try {
      if (crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(codigo))) vale = true;
    } catch (_) { /* largos distintos: no vale */ }
  }
  return vale;
}

function urlDeVerificacion(numero, codigo) {
  const base = process.env.TITULOS_URL || 'https://sebabru.com/titulo/';
  return codigo
    ? `${base}?n=${encodeURIComponent(numero)}&c=${codigo}`
    : `${base}?n=${encodeURIComponent(numero)}`;
}

// El PDF del titulo: abre la hoja imprimible en un Chrome del servidor con
// los datos en el fragmento de la URL y la imprime. Calcado de pdfDeCarta.
// El fragmento no viaja al servidor, asi que el DNI no queda en los logs de
// acceso de Hosting.
async function pdfDeTitulo(registro) {
  const formacion = FORMACIONES_TITULO[registro.curso];
  if (!formacion) throw new Error(`formación desconocida: ${registro.curso}`);

  const chromium = require('@sparticuz/chromium');
  const puppeteer = require('puppeteer-core');

  // El QR se arma aca y viaja como data URL dentro del payload: es distinto
  // para cada persona, asi que no puede ser un archivo hermano de la hoja, y
  // generarlo aca evita meter una libreria de QR (o un CDN) en el frontend.
  let qr = '';
  try {
    const QR = require('qrcode');
    qr = await QR.toDataURL(urlDeVerificacion(registro.numero, registro.codigo), {
      margin: 0,
      width: 440,
      errorCorrectionLevel: 'M',
      color: { dark: '#3D2B0EFF', light: '#F8F5EFFF' },
    });
  } catch (error) {
    // Un titulo sin QR sigue siendo valido: el numero esta impreso al lado.
    functions.logger.error('No se pudo armar el QR del titulo', { numero: registro.numero, message: error.message });
  }

  const payload = {
    plantilla: formacion.plantilla || 'curso',
    nombre: registro.nombre,
    dni: registro.dni,
    curso: formacion.curso,
    titulo: tituloPara(formacion, registro.pronombre),
    fecha: fechaLargaTitulo(registro.fecha),
    numero: registro.numero,
    qr,
    // Solo los usa la plantilla 'seminario', que no trae el texto escrito.
    ...(formacion.encabezado ? { encabezado: formacion.encabezado } : {}),
    ...(formacion.cuerpo || {}),
  };
  const hoja = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const url = `${process.env.TITULO_HOJA_URL || 'https://sebabru.com/escuela/titulo/hoja.html'}#hoja=${hoja}`;

  const browser = await puppeteer.launch({
    args: process.env.CHROME_LOCAL ? [] : chromium.args,
    // A4 horizontal a 96 dpi. El tamano real del PDF lo fija el @page de la
    // hoja; esto es para que el layout se calcule en la proporcion correcta.
    defaultViewport: { width: 1123, height: 794 },
    executablePath: process.env.CHROME_LOCAL || await chromium.executablePath(),
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForFunction('window.hojaLista || window.hojaError', { timeout: 60000 });
    const error = await page.evaluate('window.hojaError');
    if (error) throw new Error(`La hoja no se pudo armar: ${error}`);
    await page.emulateMediaType('print');
    return Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  } finally {
    await browser.close();
  }
}

function nombreDeArchivoTitulo(registro) {
  const limpio = String(registro.nombre || 'Titulo').replace(/[^\p{L}\p{N} .-]/gu, '').trim();
  return `Título - ${limpio || 'Titulo'} - ${registro.numero}.pdf`;
}

// Lo mismo que valida emitirTitulo, en un solo lugar, porque descargarTitulo
// tambien tiene que decidir sobre el mismo registro.
const NOMBRE_TITULO_VALIDO = /^[\p{L}\p{M} .'-]+$/u;

function validarDatosDeTitulo(body) {
  const curso = sanitizeTexto(body?.curso, 60);
  const formacion = FORMACIONES_TITULO[curso];
  if (!formacion) return { error: 'Esa formación no entrega título por acá.' };

  const nombre = sanitizeTexto(body?.nombre, 80).replace(/\s+/g, ' ');
  if (!nombre || !NOMBRE_TITULO_VALIDO.test(nombre) || nombre.split(' ').length < 2) {
    return { error: 'Escribí tu nombre y tu apellido, como querés que salga impreso.' };
  }

  // Se acepta con puntos porque es como se escribe, y se guarda sin ellos.
  const dni = String(body?.dni ?? '').replace(/[.\s]/g, '');
  if (!/^\d{7,9}$/.test(dni)) {
    return { error: 'El DNI tiene que ser de 7 a 9 números, sin letras.' };
  }

  // Solo se pide cuando el titulo marca genero. Si no lo marca, lo que venga
  // se descarta: no se guarda un dato que no se usa.
  let pronombre = 'x';
  if (pidePronombre(formacion)) {
    pronombre = sanitizeTexto(body?.pronombre, 1);
    if (!PRONOMBRES_TITULO[pronombre]) {
      return { error: 'Elegí con qué pronombres querés que figure tu título.' };
    }
  }

  return { curso, formacion, nombre, dni, pronombre };
}

const TOPE_REEMISIONES_TITULO = 3;

// -------------------------------------------------------
// emitirTitulo: registra el titulo y encola el mail.
//
// Idempotente por diseno: el doc se llama email__curso, asi que volver a
// emitir corrige el nombre sin cambiar el numero. Eso es a proposito y
// resuelve el soporte mas probable (un nombre mal tipeado), con un tope para
// que no sea un generador infinito de mails.
// -------------------------------------------------------
exports.emitirTitulo = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Entrá con tu cuenta de la escuela para emitir tu título.' });
  }
  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  if (!(await checkRateLimit('emitirTitulo', req, 5))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const email = (decodedToken.email || '').toLowerCase().trim();
  if (!email) return res.status(403).json({ error: 'Tu cuenta no tiene un mail asociado.' });

  const datos = validarDatosDeTitulo(req.body);
  if (datos.error) return res.status(400).json({ error: datos.error });
  const { curso, formacion, nombre, dni, pronombre } = datos;

  // Sin prefijo no hay numero, y sin numero el titulo no vale nada.
  if (!formacion.prefijoNumero) {
    functions.logger.error('Formacion sin prefijo de numero', { curso });
    await custodiar({
      endpoint: 'emitirTitulo', motivo: 'formacion_sin_prefijo', gravedad: 'grave',
      datos: { curso, nombre, dni, pronombre }, contacto: { email, nombre }, req,
    });
    return res.status(503).json({ error: 'Todavía no podemos emitir este título. Escribinos a info@sebabru.com.' });
  }

  // Mismo mensaje para "no cursaste esto" y "todavia no te habilitamos el
  // aula": esta respuesta no tiene por que decir quien egreso y quien no.
  const SIN_DERECHO = 'No encontramos un título a tu nombre para esa formación. Si creés que es un error, escribinos a info@sebabru.com.';

  try {
    // Dos caminos para tener derecho, y alcanza con uno:
    //
    //  - El aula: para un ano suelto, tener el curso habilitado en la cuenta
    //    ya dice que lo curso. Es el caso facil y no necesita carga manual.
    //  - El padron: titulos_habilitados/{email}, que carga Seba a mano con
    //    la herramienta titulos.js. Sirve para dos cosas: dejar pasar a
    //    alguien que curso pero no figura en el aula, y seguir entregando
    //    titulos despues de cerrar la emision, sin reabrirla para todos.
    const [usuario, habilitado] = await Promise.all([
      _db.collection('usuarios').doc(email).get(),
      _db.collection('titulos_habilitados').doc(email).get(),
    ]);
    const cursosDeLaCuenta = Array.isArray(usuario.data()?.cursos) ? usuario.data().cursos : [];
    const delPadron = Array.isArray(habilitado.data()?.formaciones) ? habilitado.data().formaciones : [];

    const porPadron = delPadron.includes(curso);
    const porAula = emisionAbierta(formacion)
      && (formacion.cursosHabilitantes || [curso]).some((c) => cursosDeLaCuenta.includes(c));

    if (!porPadron && !porAula) {
      // Es el caso de soporte mas frecuente ("cursé y no figuro"), y hasta
      // ahora no dejaba nada: Seba se enteraba por un mail de la persona y
      // tenia que pedirle los datos de nuevo para cargarla al padron. Ahora
      // el pedido queda con todo lo necesario para decidir y habilitarla.
      //
      // Va como 'normal' y no 'grave': la mayoria son legitimos pero no
      // urgentes, y aparecen en el resumen diario.
      functions.logger.info('Pedido de titulo sin derecho', { email, curso });
      await custodiar({
        endpoint: 'emitirTitulo', motivo: 'sin_derecho', gravedad: 'normal',
        datos: { curso, nombre, dni, pronombre, cursosDeLaCuenta },
        contacto: { email, nombre }, req,
      });
      return res.status(403).json({ error: SIN_DERECHO });
    }

    const ref = _db.collection('titulos').doc(idDeTitulo(email, curso));
    const contador = _db.collection('contadores').doc('titulos');

    let registro;
    try {
      registro = await _db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);

        if (snap.exists) {
          const previo = snap.data();
          const reemisiones = Number(previo.reemisiones || 0) + 1;
          if (reemisiones > TOPE_REEMISIONES_TITULO) {
            const err = new Error('tope de reemisiones');
            err.codigoTitulo = 'tope_reemisiones';
            throw err;
          }
          const actualizado = new Date().toISOString();
          tx.update(ref, { nombre, dni, pronombre, reemisiones, actualizado });
          // El numero y la fecha de emision NO se tocan: el titulo es el
          // mismo, solo se corrigio como esta escrito.
          return { ...previo, nombre, dni, pronombre, reemisiones, actualizado };
        }

        const snapContador = await tx.get(contador);
        const clave = claveContadorTitulo(formacion);
        const usados = Number((snapContador.exists ? snapContador.data()[clave] : 0) || 0);
        const siguiente = usados + 1;
        const numero = numeroDeTitulo(formacion, siguiente);
        const nuevo = {
          email, curso, nombre, dni, pronombre, numero,
          codigo: codigoDeTitulo(numero),
          anio: formacion.anio,
          fecha: diaLocal(Date.now()),
          reemisiones: 0,
          anulado: false,
          emitidoEn: new Date().toISOString(),
        };
        tx.set(contador, { [clave]: siguiente }, { merge: true });
        tx.set(ref, nuevo);
        return nuevo;
      });
    } catch (error) {
      if (error.codigoTitulo === 'tope_reemisiones') {
        return res.status(409).json({
          error: 'Ya emitiste este título tres veces. Si todavía hay algo mal escrito, escribinos a info@sebabru.com y lo corregimos a mano.',
          codigo: 'tope_reemisiones',
        });
      }
      throw error;
    }

    if (registro.anulado) {
      return res.status(403).json({ error: SIN_DERECHO });
    }

    // La cola del mail. Nunca tira: una falla de Brevo, de Gmail o de
    // Firestore no puede dejar a la persona sin su titulo, que ya quedo
    // registrado y se puede bajar igual desde la pagina.
    try {
      await _db.collection('envios_titulo')
        .doc(`${idDeTitulo(email, curso)}__${registro.reemisiones}`)
        .set({
          ...registro,
          reemision: registro.reemisiones > 0,
          enviado: null,
          creado: new Date().toISOString(),
        });
    } catch (error) {
      functions.logger.error('No se pudo encolar el mail del titulo', { email, numero: registro.numero, message: error.message });
    }

    functions.logger.info('Titulo emitido', {
      email, curso, numero: registro.numero, reemisiones: registro.reemisiones,
    });

    return res.status(200).json({
      ok: true,
      numero: registro.numero,
      fecha: registro.fecha,
      fechaLarga: fechaLargaTitulo(registro.fecha),
      nombre: registro.nombre,
      curso: formacion.curso,
      titulo: tituloPara(formacion, registro.pronombre),
      reemisiones: registro.reemisiones,
      verificacion: urlDeVerificacion(registro.numero, registro.codigo),
    });

  } catch (error) {
    functions.logger.error('Error en emitirTitulo:', error.message);
    return res.status(500).json({ error: 'No pudimos emitir tu título. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// enviarTitulo: arma el PDF y lo manda por mail.
//
// Cola propia, no mails_salientes: el adjunto pasa el tope de 700 KiB que
// tiene la cola de mails, y Puppeteer necesita 2 GiB. Mismo arreglo que
// enviarCartaInscripcion.
// -------------------------------------------------------
exports.enviarTitulo = onDocumentCreated({
  document: 'envios_titulo/{id}',
  database: 'cursos',
  region: 'us-central1',
  memory: '2GiB',
  timeoutSeconds: 120,
  maxInstances: 3,
}, async (event) => {
  ensureInit();

  // event.data es la foto del momento de la creacion y los triggers son
  // at-least-once: se relee para no mandar dos veces el mismo titulo.
  const ref = event.data?.ref;
  if (!ref) return;
  const fresco = await ref.get();
  const envio = fresco.data();
  if (!envio || envio.enviado) return;

  const formacion = FORMACIONES_TITULO[envio.curso];
  if (!formacion) {
    functions.logger.error('Envio de titulo con formacion desconocida', { curso: envio.curso });
    return;
  }

  let pdf = null;
  let motivo = '';
  try {
    pdf = await pdfDeTitulo(envio);
  } catch (error) {
    motivo = error.message;
    functions.logger.error('No se pudo armar el PDF del titulo:', error.message);
  }

  const primerNombre = escapeHtml((envio.nombre || '').split(' ')[0]);
  const parrafos = envio.reemision
    ? [
        primerNombre ? `${primerNombre}, acá va tu título corregido.` : 'Acá va tu título corregido.',
        `Es el mismo certificado de <strong>${escapeHtml(formacion.curso)}</strong>, con el mismo número (${escapeHtml(envio.numero)}), con el nombre como lo escribiste ahora. El anterior queda sin efecto.`,
      ]
    : [
        primerNombre ? `${primerNombre}, felicitaciones.` : '¡Felicitaciones!',
        `Acá va tu título de <strong>${escapeHtml(formacion.curso)}</strong>, que te acredita como <strong>${escapeHtml(tituloPara(formacion, envio.pronombre))}</strong>.`,
        `El número de certificado es <strong>${escapeHtml(envio.numero)}</strong>. Quien quiera comprobar que es auténtico puede escanear el código del título o entrar a <a href="${urlDeVerificacion(envio.numero, envio.codigo)}">esta página</a>.`,
        'Gracias por haber cursado. Que lo uses mucho.',
      ];
  if (!pdf) {
    parrafos.push('El PDF no se pudo armar en este momento, así que este mail va sin el archivo adjunto. Podés bajarlo cuando quieras desde la escuela, en <a href="https://sebabru.com/escuela/certificados/">sebabru.com/escuela/certificados</a>, y si sigue sin salir respondé este mail.');
  } else {
    parrafos.push('Te lo adjunto acá y lo podés volver a bajar cuando quieras desde <a href="https://sebabru.com/escuela/certificados/">sebabru.com/escuela/certificados</a>.');
  }
  // La firma va al final, despues del parrafo del adjunto: antes este mail
  // era el unico de los siete que terminaba sin firmar.
  parrafos.push('Seba');

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
  });
  // Igual que enviarCarta: este trigger corre SIN retry, asi que un fallo de
  // Gmail no tiene segunda vuelta. La persona emitio su titulo y no le llego:
  // es grave y avisa siempre. El PDF no se adjunta a la custodia (es
  // determinístico y se regenera desde el registro de "titulos"), pero si el
  // numero, que es lo que hace falta para reenviarlo.
  try {
    await transporter.sendMail({
      from: `"Seba Bru Astrología" <${process.env.GMAIL_USER}>`,
      to: envio.email,
      subject: envio.reemision
        ? `Tu título corregido — ${formacion.curso}`
        : `Tu título — ${formacion.curso}`,
      html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.6;">
        ${parrafos.map((p) => `<p>${p}</p>`).join('')}
        ${pieDeMail()}
      </div>`,
      text: textoDeParrafos(parrafos),
      attachments: pdf ? [{
        filename: nombreDeArchivoTitulo(envio),
        content: pdf,
        contentType: 'application/pdf',
      }] : [],
    });
  } catch (error) {
    functions.logger.error('No se pudo mandar el título:', error.message);
    await custodiar({
      endpoint: 'enviarTitulo',
      motivo: 'titulo_no_enviado',
      gravedad: 'grave',
      avisarSiempre: true,
      datos: {
        numero: envio.numero, email: envio.email, nombre: envio.nombre,
        formacion: formacion.curso, reemision: Boolean(envio.reemision),
        conPdf: Boolean(pdf), error: String(error.message).slice(0, 500),
      },
      contacto: { email: envio.email, nombre: envio.nombre },
    });
    // Se sigue tirando: el documento queda con enviado en null y lo levanta
    // revisarPendientes. El titulo ya existe y se puede bajar de la escuela.
    throw error;
  }

  await ref.update({
    enviado: new Date().toISOString(),
    conPdf: Boolean(pdf),
    motivo: motivo || null,
  });

  // El aviso a Seba va por la cola de mails: es el unico de los dos que
  // puede esperar, y asi no se pagan dos conexiones SMTP en serie.
  await mails.encolarMail(_db, {
    para: AVISOS_INSCRIPCION,
    asunto: `${envio.reemision ? 'Título corregido' : 'Título emitido'} — ${envio.numero}`,
    motivo: 'titulo-emitido',
    id: `aviso-titulo-${fresco.id}`,
    html: `<p><strong>${escapeHtml(envio.nombre)}</strong> (${escapeHtml(envio.email)}) emitió su título de ${escapeHtml(formacion.curso)}.</p>
      <p>Número: ${escapeHtml(envio.numero)}<br>DNI: ${escapeHtml(envio.dni)}<br>Reemisiones: ${Number(envio.reemisiones || 0)}</p>
      ${pdf ? '' : `<p><strong>El mail salió sin el PDF</strong>: ${escapeHtml(motivo)}. Conviene revisarlo.</p>`}`,
  });

  functions.logger.info('Titulo enviado', { numero: envio.numero, conPdf: Boolean(pdf) });
});

// -------------------------------------------------------
// descargarTitulo: regenera el PDF y lo entrega.
//
// El PDF no se guarda en ningun lado, asi que esto lo vuelve a armar a
// partir del registro. Es la descarga del momento y tambien la de dentro de
// dos anos: con los mismos datos sale el mismo titulo.
// -------------------------------------------------------
exports.descargarTitulo = functions.runWith({ memory: '2GB', timeoutSeconds: 60 })
  .https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Entrá con tu cuenta de la escuela para bajar tu título.' });
  }
  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  if (!(await checkRateLimit('descargarTitulo', req, 10))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const email = (decodedToken.email || '').toLowerCase().trim();
  if (!email) return res.status(403).json({ error: 'Tu cuenta no tiene un mail asociado.' });

  const curso = sanitizeTexto(req.query?.curso, 60);
  if (!FORMACIONES_TITULO[curso]) return res.status(400).json({ error: 'Pedido inválido.' });

  try {
    // Solo el propio: el id del documento se arma con el email del token, no
    // con nada que venga en el pedido.
    const snap = await _db.collection('titulos').doc(idDeTitulo(email, curso)).get();
    if (!snap.exists || snap.data().anulado) {
      return res.status(404).json({ error: 'Todavía no emitiste este título.' });
    }

    const pdf = await pdfDeTitulo(snap.data());

    functions.logger.info('Titulo descargado', { email, numero: snap.data().numero });
    res.set('Content-Type', 'application/pdf');
    // El nombre lleva acentos: filename* en UTF-8, y un filename sin
    // acentos de respaldo para los clientes viejos.
    const archivo = nombreDeArchivoTitulo(snap.data());
    const ascii = archivo.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '');
    res.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(archivo)}`);
    // Lleva el DNI impreso: que no quede en cache de proxies ni del browser.
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);

  } catch (error) {
    functions.logger.error('Error en descargarTitulo:', error.message);
    return res.status(500).json({ error: 'No pudimos armar tu título ahora. Probá de nuevo en unos minutos.' });
  }
});

// -------------------------------------------------------
// verificarTitulo: la comprobacion publica de /titulo/.
//
// Contesta solo nombre, formacion y fecha. Nunca el DNI ni el mail: el PDF
// es de la persona, esta pagina es para quien lo recibe.
//
// Pide el codigo ademas del numero. Los numeros son correlativos, asi que
// sin el codigo este endpoint seria un listado de egresadxs recorrible de a
// uno.
// -------------------------------------------------------
exports.verificarTitulo = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  if (!(await checkRateLimit('verificarTitulo', req, 30))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  // Un solo mensaje para todo lo que no valida: numero inexistente, codigo
  // equivocado y titulo anulado contestan lo mismo.
  const NO_VALE = { ok: false, error: 'No encontramos ningún título con ese número.' };

  const numero = sanitizeTexto(req.query?.n, 32);
  const codigo = sanitizeTexto(req.query?.c, 32);
  // 4-1122-2601. El correlativo puede pasar de dos digitos si alguna vez se
  // emiten mas de 99 en un ano, asi que se aceptan de 4 en adelante.
  // 8 son los codigos viejos, ya impresos en los PDF entregados; 16 los
  // nuevos. Ver codigoDeTitulo.
  if (!/^\d-\d{4}-\d{4,6}$/.test(numero) || !/^(?:[0-9a-f]{8}|[0-9a-f]{16})$/.test(codigo)) {
    return res.status(404).json(NO_VALE);
  }

  const vale = codigoDeTituloVale(numero, codigo);
  if (vale === null) return res.status(500).json({ ok: false, error: 'No podemos verificar títulos en este momento.' });
  if (!vale) return res.status(404).json(NO_VALE);

  try {
    const snap = await _db.collection('titulos').where('numero', '==', numero).limit(1).get();
    if (snap.empty) return res.status(404).json(NO_VALE);

    const t = snap.docs[0].data();
    if (t.anulado) return res.status(404).json(NO_VALE);

    const formacion = FORMACIONES_TITULO[t.curso];
    return res.status(200).json({
      ok: true,
      numero: t.numero,
      nombre: t.nombre,
      curso: formacion ? formacion.curso : t.curso,
      titulo: formacion ? tituloPara(formacion, t.pronombre) : '',
      anio: t.anio || null,
      fecha: fechaLargaTitulo(t.fecha),
    });
  } catch (error) {
    functions.logger.error('Error en verificarTitulo:', error.message);
    return res.status(500).json({ ok: false, error: 'No pudimos verificar el título ahora.' });
  }
});

// -------------------------------------------------------
// misTitulos: que puede emitir esta persona y que ya emitio.
//
// Es lo que pinta /escuela/certificados/. Sin esto la pagina tendria que
// adivinar: probar a emitir para enterarse de si tiene derecho, o traerse el
// catalogo de formaciones al navegador. Devuelve solo lo propio.
// -------------------------------------------------------
exports.misTitulos = functions.https.onRequest(async (req, res) => {
  setCors(req, res, 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  ensureInit();

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Entrá con tu cuenta de la escuela.' });
  }
  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  if (!(await checkRateLimit('misTitulos', req, 30))) {
    return res.status(429).json({ error: 'Demasiados pedidos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  const email = (decodedToken.email || '').toLowerCase().trim();
  if (!email) return res.status(403).json({ error: 'Tu cuenta no tiene un mail asociado.' });

  try {
    const [usuario, habilitado, emitidos, legado] = await Promise.all([
      _db.collection('usuarios').doc(email).get(),
      _db.collection('titulos_habilitados').doc(email).get(),
      _db.collection('titulos').where('email', '==', email).get(),
      // Los cuatro certificados viejos, los que se hicieron a mano antes de
      // que existiera todo esto. Se mira aca para que la pagina sepa si
      // ofrecer el boton de la descarga vieja sin tener que probar a bajarlo.
      _db.collection('certificados').doc(email).get(),
    ]);

    const cursosDeLaCuenta = Array.isArray(usuario.data()?.cursos) ? usuario.data().cursos : [];
    const delPadron = Array.isArray(habilitado.data()?.formaciones) ? habilitado.data().formaciones : [];
    const yaEmitidos = new Map(emitidos.docs.map((d) => [d.data().curso, d.data()]));

    const disponibles = Object.entries(FORMACIONES_TITULO)
      .filter(([id, f]) => delPadron.includes(id)
        || (emisionAbierta(f) && (f.cursosHabilitantes || [id]).some((c) => cursosDeLaCuenta.includes(c))))
      .map(([id, f]) => {
        const emitido = yaEmitidos.get(id);
        return {
          id,
          curso: f.curso,
          anio: f.anio,
          pidePronombre: pidePronombre(f),
          // El numero que muestra la vista previa antes de emitir. Lo arma
          // el servidor para que el front no tenga que saber el formato.
          numeroMuestra: f.prefijoNumero
            ? `${f.prefijoNumero}-${String(f.anio).slice(-2)}XX`
            : '',
          // Para la vista previa, antes de que exista ningun registro.
          titulos: typeof f.titulo === 'string' ? { x: f.titulo } : f.titulo,
          plantilla: f.plantilla || 'curso',
          // El texto del cuerpo viaja tal cual al front: la vista previa
          // arma la hoja por su cuenta (no pasa por pdfDeTitulo), asi que
          // sin esto el parrafo sale vacio y la persona confirma a ciegas.
          encabezado: f.encabezado || '',
          cuerpo: f.cuerpo || null,
          emitido: emitido && !emitido.anulado ? {
            numero: emitido.numero,
            nombre: emitido.nombre,
            dni: emitido.dni,
            pronombre: emitido.pronombre || 'x',
            fecha: emitido.fecha,
            fechaLarga: fechaLargaTitulo(emitido.fecha),
            reemisiones: Number(emitido.reemisiones || 0),
            restantes: Math.max(0, TOPE_REEMISIONES_TITULO - Number(emitido.reemisiones || 0)),
            verificacion: urlDeVerificacion(emitido.numero, emitido.codigo),
          } : null,
          // El nombre con el que viene prellenado el formulario la primera
          // vez. Es editable: lo que vale es como lo quiere escrito.
          sugerido: (usuario.data()?.nombre || decodedToken.name || '').trim(),
        };
      });

    return res.status(200).json({
      ok: true,
      titulos: disponibles,
      legado: legado.exists ? { curso: legado.data().curso || '' } : null,
    });

  } catch (error) {
    functions.logger.error('Error en misTitulos:', error.message);
    return res.status(500).json({ error: 'No pudimos cargar tus títulos. Probá de nuevo en unos minutos.' });
  }
});
