// Origen de la visita: si se llega al sitio con utm_source / utm_medium /
// utm_campaign o gclid en la direccion, se guardan (con la pagina de
// llegada y la fecha) por 30 dias. Cada pago, inscripcion o suscripcion los
// manda al servidor con window.sbOrigen(), y se ven en la planilla, en el
// padron y en /escuela/admin -> Compras.
//
// SE GUARDA LA PRIMERA, NO LA ULTIMA (decision de Seba del 05/12/2026).
// Hasta esa fecha eran 60 dias y cada visita con parametros pisaba a la
// anterior, asi que una compra quedaba atribuida al ultimo clic -- que casi
// siempre es el mailing o un link propio, o sea el canal que ya tenia a esa
// persona, no el que la trajo. Ahora manda el primero: lo que se quiere
// saber es que la descubrio.
//
// La contracara, para tenerla a la vista: quien llego por Instagram hace
// veinte dias y hoy entra por el mailing queda atribuido a Instagram. Eso es
// lo que significa "la primera", no un error.
(function () {
    var CLAVE = 'sb_origen';
    var DIAS = 30;

    // Lo guardado, si todavia esta vigente. Una sola cuenta de los 30 dias
    // para las dos cosas que la necesitan (decidir si se pisa, y contestarle
    // a quien pregunta): con dos cuentas separadas, cambiar una y olvidarse
    // de la otra dejaria un origen que no se puede leer pero tampoco se
    // reemplaza, o sea una atribucion muerta para siempre.
    function vigente() {
        try {
            var o = JSON.parse(localStorage.getItem(CLAVE) || 'null');
            if (!o || !o.fecha || Date.now() - Date.parse(o.fecha) > DIAS * 864e5) return null;
            return o;
        } catch (e) { return null; }
    }

    try {
        var q = new URLSearchParams(window.location.search);
        var o = {
            source: q.get('utm_source'),
            medium: q.get('utm_medium'),
            campaign: q.get('utm_campaign'),
            gclid: q.get('gclid')
        };
        // Si ya hay uno vigente no se toca: el primero es el que vale.
        if ((o.source || o.medium || o.campaign || o.gclid) && !vigente()) {
            o.landing = window.location.pathname;
            o.fecha = new Date().toISOString();
            var limpio = {};
            for (var k in o) if (o[k]) limpio[k] = String(o[k]).slice(0, 200);
            localStorage.setItem(CLAVE, JSON.stringify(limpio));
        }
    } catch (e) { /* sin localStorage: no se guarda el origen */ }

    window.sbOrigen = vigente;
})();

// LA COMPRA QUE EMPEZO Y TODAVIA NO VOLVIO
//
// Quien aprieta "Pagar" se va del sitio: la compra se confirma recien cuando
// vuelve, en otra pagina, y para entonces no queda nada de lo que estaba
// mirando. Esto deja anotado que se vendio y por cuanto, y la pagina de
// vuelta lo levanta para mandar el `purchase` de GA4 con su monto.
//
// Estaba adentro de medicion.js, que solo cargan las paginas de venta
// (/lilith, /linaje y las de /carta-natal/): los checkouts de los cursos
// -- /escuela/abierta/ y las aulas -- no lo cargan, asi que no anotaban nada
// y el `purchase` llegaba sin `value`. Eso es lo que hacia que GA4 informara
// $0 de ingresos. Vive aca porque origen.js es el unico JS que cargan TODAS
// las paginas, y porque es el mismo tema: de donde salio y cuanto valio.
//
// El monto lo dice el SERVIDOR, en la respuesta de crearPago /
// crearPagoPaypal / crearPagoLibro. No se calcula en el navegador: el
// servidor es el unico que aplico el cupon.
(function () {
    window.sbCompraPendiente = function (datos) {
        try {
            var d = datos || {};
            localStorage.setItem('sb_compra_pendiente', JSON.stringify({
                producto: d.producto || '',
                nombre: d.nombre || d.producto || '',
                value: d.value || 0,
                currency: d.currency || 'ARS',
                metodo: d.metodo || '',
                regalo: !!d.regalo,
                // Un id propio, para el caso en que la vuelta no traiga
                // ninguno del medio de pago: sirve para no medir dos veces la
                // misma compra si la persona recarga la pagina de gracias.
                id: d.id || ('pend_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
                t: Date.now()
            }));
        } catch (e) { /* sin localStorage: la compra se mide igual, sin monto */ }
    };
})();

// Atribucion al copiar: si alguien selecciona y copia un tramo largo del
// sitio, el portapapeles se lleva pegada la firma y la URL de la pagina. No
// impide copiar nada (eso no se puede): hace que la copia llegue firmada al
// lugar donde se pegue.
//
// Va por el evento 'copy' y no por texto escondido en el HTML a proposito.
// Un <span> en font-size:0 consigue lo mismo, pero el texto oculto esta
// nombrado en las politicas de spam de Google y un lector de pantalla lo lee
// igual: quien usa uno se comeria la firma en medio de cada parrafo. Aca no
// hay nada escondido en el DOM.
//
// Esta en origen.js porque es el unico JS que cargan TODAS las paginas,
// incluidas las 196 generadas de /carta-natal/ y las del Kit: asi no hay que
// tocar ningun HTML y el proximo regenerado no lo pisa.
(function () {
    var MINIMO = 200;  // debajo de esto no se firma: copiar una palabra para
                       // buscarla en otro lado tiene que seguir siendo limpio.

    document.addEventListener('copy', function (e) {
        try {
            var a = document.activeElement;
            if (a) {
                var t = (a.tagName || '').toLowerCase();
                if (t === 'input' || t === 'textarea' || a.isContentEditable) return;
            }

            var sel = window.getSelection();
            if (!sel || sel.isCollapsed) return;

            var texto = String(sel);
            if (texto.trim().length < MINIMO) return;

            var url = 'https://sebabru.com' + window.location.pathname;
            var firma = 'Seba Bru, ' + url;

            var dt = e.clipboardData || window.clipboardData;
            if (!dt) return;

            dt.setData('text/plain', texto + '\n\n\u2014 ' + firma);

            var div = document.createElement('div');
            div.appendChild(sel.getRangeAt(0).cloneContents());
            dt.setData(
                'text/html',
                div.innerHTML +
                '<p>&mdash; Seba Bru, <a href="' + encodeURI(url) + '">' +
                encodeURI(url) + '</a></p>'
            );

            e.preventDefault();
        } catch (err) { /* si algo falla, copiar tiene que seguir andando */ }
    });
})();

// CLICS MARCADOS CON data-ga, EN TODAS LAS PAGINAS
//
// medicion.js ya hacia esto, pero solo lo cargan 204 de las 275 paginas con
// Analytics: las de venta y las generadas de /carta-natal/. Afuera quedaban
// justo los clics que cierran un circuito -- escribirle a Clari, sumarse a la
// comunidad de WhatsApp --, que viven en la home, en /formaciones/, en
// /libros/ y en las paginas de lunacion. Poner el atributo ahi no alcanzaba:
// no habia nadie escuchando.
//
// Esta version es la basica a proposito: nombre del evento y cuatro
// parametros de texto. Lo que lee precios, sigue descuentos y anota la compra
// pendiente sigue viviendo en medicion.js, que es donde hace falta.
//
// LAS DOS NO PUEDEN CORRER JUNTAS: en una pagina que carga los dos archivos,
// cada clic se mediria dos veces. medicion.js prende window.sbMedicionCompleta
// al cargar y este bloque se corre a un lado. El orden no importa, porque la
// bandera se mira al momento del clic y no al registrar el listener.
(function () {
    document.addEventListener('click', function (e) {
        try {
            if (window.sbMedicionCompleta) return;
            // La vista previa del panel no se mide, por la misma razon que
            // agenda.js: serian los clics de Seba contados como si fueran de
            // alguien. Es el unico lugar del sitio donde una pantalla publica
            // se abre tambien desde adentro.
            if (window.location.search.indexOf('p=previsualizacion') !== -1) return;
            var el = e.target.closest ? e.target.closest('[data-ga]') : null;
            if (!el || el.type === 'checkbox') return;
            if (typeof window.gtag !== 'function') return;

            var d = el.dataset;
            var p = {};
            if (d.gaProducto) p.producto = d.gaProducto;
            if (d.gaDestino) p.destino = d.gaDestino;
            if (d.gaSeccion) p.seccion = d.gaSeccion;
            if (d.gaMetodo) p.metodo = d.gaMetodo;
            window.gtag('event', d.ga, p);
        } catch (err) { /* medir nunca puede romper un clic */ }
    }, true);
})();
