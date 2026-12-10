// Manual de Primer Año: la pagina de /escuela/manual/.
//
// El EPUB no esta en el hosting: lo entrega la function manualEpub, solo con
// sesion de la escuela y a quien tenga al menos un curso habilitante (la regla
// y las excepciones estan en functions/index.js, junto a MANUAL_EXCLUIDOS).
// Aca se pide una sola vez y alimenta al lector (window.ManualFuente, que usa
// lector.js).
//
// EL EPUB NO SE BAJA (decision de Seba, 19/11/2026): se saco el boton
// "Descargar EPUB". El EPUB sigue siendo el formato en el que viaja, pero es un
// detalle de como esta hecho, no algo que la persona reciba.
//
// Lo que SI se baja, desde el 10/12/2026, es el PDF para imprimir: otra puerta
// (manualPdf) con el mismo permiso, y otro archivo (A4, dos paginas por hoja).
// No es el manual de la pantalla en otro envase: es la version para imprimir.
import { auth } from '../firebase.js';
import { onAuthStateChanged, getIdToken } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

const URL_MANUAL = 'https://us-central1-sebabru-e5563.cloudfunctions.net/manualEpub';
const URL_MANUAL_PDF = 'https://us-central1-sebabru-e5563.cloudfunctions.net/manualPdf';

const $ = (id) => document.getElementById(id);

const mostrar = (id) => {
    ['manual-cargando', 'manual-sin-sesion', 'manual-sin-acceso', 'manual-listo'].forEach((x) => {
        const el = $(x);
        if (el) el.hidden = x !== id;
    });
};

// El EPUB, cuando llega. lector.js puede pedir el texto antes (si se entra con
// #leer), asi que ManualFuente espera a esta promesa en vez de fallar.
let resolverEpub, rechazarEpub;
const epubListo = new Promise((ok, mal) => { resolverEpub = ok; rechazarEpub = mal; });
epubListo.catch(() => {});

// Arma, desde el EPUB, el HTML con un <section class="capitulo"> por capitulo
// que espera el lector. Sigue el orden del spine y cambia las imagenes del
// zip por URLs locales (blob:), porque el lector no puede leer adentro del zip.
async function textoDelEpub(blob) {
    const zip = await window.JSZip.loadAsync(blob);
    const xml = async (ruta) => new DOMParser().parseFromString(await zip.file(ruta).async('string'), 'application/xml');

    const container = await xml('META-INF/container.xml');
    const rutaOpf = container.querySelector('rootfile').getAttribute('full-path');
    const dirOpf = rutaOpf.includes('/') ? rutaOpf.slice(0, rutaOpf.lastIndexOf('/') + 1) : '';
    const opf = await xml(rutaOpf);

    const manifiesto = {};
    opf.querySelectorAll('manifest > item').forEach((it) => {
        manifiesto[it.getAttribute('id')] = { href: it.getAttribute('href'), tipo: it.getAttribute('media-type') };
    });
    const resolver = (base, rel) => new URL(rel, 'http://x/' + base).pathname.slice(1);

    const partes = [];
    for (const ref of opf.querySelectorAll('spine > itemref')) {
        const item = manifiesto[ref.getAttribute('idref')];
        if (!item || item.tipo !== 'application/xhtml+xml') continue;
        const ruta = dirOpf + item.href;
        const doc = new DOMParser().parseFromString(await zip.file(ruta).async('string'), 'application/xhtml+xml');
        const seccion = doc.querySelector('section.capitulo');
        if (!seccion) continue;  // portada y separadores de bloque: el lector arma los suyos
        for (const img of seccion.querySelectorAll('img[src]')) {
            const archivo = zip.file(resolver(ruta, img.getAttribute('src')));
            if (archivo) img.setAttribute('src', URL.createObjectURL(await archivo.async('blob')));
        }
        partes.push(new XMLSerializer().serializeToString(seccion));
    }
    return partes.join('\n');
}

window.ManualFuente = () => epubListo.then(textoDelEpub);

async function mensajeDeError(resp, respaldo) {
    try {
        const datos = await resp.json();
        return datos.error || respaldo;
    } catch (e) {
        return respaldo;
    }
}

async function traerManual(usuario) {
    mostrar('manual-cargando');
    let resp;
    try {
        const token = await getIdToken(usuario);
        resp = await fetch(URL_MANUAL, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
        $('manual-error').textContent = 'No pudimos conectarnos. Revisá tu conexión y recargá la página.';
        mostrar('manual-sin-acceso');
        rechazarEpub(e);
        return;
    }
    if (resp.status === 401) {
        mostrar('manual-sin-sesion');
        rechazarEpub(new Error('sin sesion'));
        return;
    }
    if (!resp.ok) {
        $('manual-error').textContent = await mensajeDeError(resp, 'No pudimos abrir el manual. Probá de nuevo en unos minutos.');
        mostrar('manual-sin-acceso');
        rechazarEpub(new Error('manual ' + resp.status));
        return;
    }

    const blob = await resp.blob();
    resolverEpub(blob);

    document.querySelectorAll('.manual-email').forEach((el) => { el.textContent = usuario.email || ''; });
    mostrar('manual-listo');
    if (window.gtag) window.gtag('event', 'manual_habilitado');
}

// Baja un blob sin dejar una URL publica dando vueltas.
function bajarBlob(blob, nombre) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

// El PDF para imprimir. Son casi 7 MB, asi que el boton avisa que esta
// trabajando: en un telefono la espera se siente. El error va al lado del
// boton y NO cambia de seccion: la persona ya esta leyendo el manual y
// perder la pantalla por un fallo de la descarga seria peor que el fallo.
function prepararImpresion() {
    const boton = $('manual-imprimir');
    if (!boton) return;
    const aviso = $('manual-imprimir-error');
    const textoOriginal = boton.innerHTML;

    boton.addEventListener('click', async () => {
        if (boton.disabled) return;
        // El boton vive adentro de #manual-listo, que esta oculto hasta que la
        // sesion se resolvio, asi que esto no deberia pasar. Si pasa, decir lo
        // que es: "no pudimos conectarnos" mandaria a mirar la conexion.
        if (!auth.currentUser) {
            if (aviso) aviso.textContent = 'Tu sesión venció. Recargá la página y volvé a entrar.';
            return;
        }
        boton.disabled = true;
        boton.textContent = 'Preparando...';
        if (aviso) aviso.textContent = '';
        try {
            const token = await getIdToken(auth.currentUser);
            const resp = await fetch(URL_MANUAL_PDF, { headers: { Authorization: `Bearer ${token}` } });
            if (!resp.ok) {
                const texto = await mensajeDeError(resp, 'No pudimos preparar el manual para imprimir. Probá de nuevo en unos minutos.');
                if (aviso) aviso.textContent = texto;
                return;
            }
            bajarBlob(await resp.blob(), 'Manual de Primer Año - Seba Bru (A4).pdf');
            if (window.gtag) window.gtag('event', 'manual_imprimir');
        } catch (e) {
            if (aviso) aviso.textContent = 'No pudimos conectarnos. Revisá tu conexión y probá de nuevo.';
        } finally {
            boton.disabled = false;
            boton.innerHTML = textoOriginal;
        }
    });
}

prepararImpresion();

onAuthStateChanged(auth, (usuario) => {
    if (!usuario) {
        mostrar('manual-sin-sesion');
        rechazarEpub(new Error('sin sesion'));
        return;
    }
    traerManual(usuario);
});
