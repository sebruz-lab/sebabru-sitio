// El boton (i) y su ventanita, para todo el sitio.
//
// Es el primer patron de ayuda contextual que tiene public/: hasta ahora la
// unica forma de explicar algo era un title= crudo (que en un telefono no
// existe) o un parrafo mas de texto en la pagina.
//
// Va con <dialog> nativo, que es el primer <dialog> del sitio: trae el Escape,
// el atrapado del foco, el fondo y la devolucion del foco al boton sin que
// haya que escribir nada. Los tres emergentes a mano que hay en public/
// (formaciones/emergente.js, .modal-overlay y .egr-modal) hacen eso a pulso.
//
// Como se usa, de lo mas barato a lo mas rico:
//
//   1) una linea, en el HTML:
//      <button type="button" data-info data-info-titulo="El cupon"
//              data-info-texto="Lo aplica Clari al cotizar."></button>
//
//   2) HTML rico, en un <template> al final del body:
//      <button type="button" data-info="como-se-lee"></button>
//      <template data-info-cuerpo="como-se-lee" data-titulo="Como se lee">...</template>
//
//   3) contenido que arma un script:
//      window.sbAviso.registrar('como-se-lee', { titulo: '...', html: '...' });
//
// El boton vacio se rellena solo con el icono. La clave se llama data-info a
// proposito: es el mismo nombre que usa la calculadora (ui/app.js), asi que
// las dos mitades del sitio nombran lo mismo igual.
(function () {
    'use strict';

    var ICONO = '<i class="fas fa-circle-info" aria-hidden="true"></i>';
    var registro = {};
    var ventana = null;
    var elTitulo = null;
    var elCuerpo = null;

    function armarVentana() {
        if (ventana) return ventana;
        ventana = document.createElement('dialog');
        ventana.className = 'sb-aviso';
        ventana.setAttribute('aria-labelledby', 'sb-aviso-titulo');
        ventana.innerHTML =
            '<div class="sb-aviso-caja">' +
                '<button type="button" class="sb-aviso-cerrar" aria-label="Cerrar">&times;</button>' +
                '<h2 class="sb-aviso-titulo" id="sb-aviso-titulo"></h2>' +
                '<div class="sb-aviso-cuerpo"></div>' +
            '</div>';
        // Va en el <body> y nunca adentro de un .section-container: ese tiene
        // transform: scale(1.05) en style.css, y un transform convierte al
        // elemento en bloque contenedor de los position:fixed de adentro.
        document.body.appendChild(ventana);
        elTitulo = ventana.querySelector('.sb-aviso-titulo');
        elCuerpo = ventana.querySelector('.sb-aviso-cuerpo');
        ventana.querySelector('.sb-aviso-cerrar').addEventListener('click', function () { ventana.close(); });
        // Con <dialog>, el clic en el fondo llega con target en el propio
        // dialog: la caja de adentro se lo come.
        ventana.addEventListener('click', function (e) { if (e.target === ventana) ventana.close(); });
        return ventana;
    }

    // Busca el contenido en los tres lugares, en orden.
    function contenidoDe(boton) {
        var clave = boton.getAttribute('data-info');
        if (clave && registro[clave]) return registro[clave];
        if (clave) {
            var tpl = document.querySelector('template[data-info-cuerpo="' + clave + '"]');
            if (tpl) {
                return {
                    titulo: tpl.getAttribute('data-titulo') || boton.getAttribute('data-info-titulo') || '',
                    html: tpl.innerHTML
                };
            }
        }
        var texto = boton.getAttribute('data-info-texto');
        if (texto) {
            var p = document.createElement('p');
            p.textContent = texto;
            return { titulo: boton.getAttribute('data-info-titulo') || '', html: p.outerHTML };
        }
        return null;
    }

    function mostrar(aviso) {
        if (!aviso) return;
        armarVentana();
        elTitulo.textContent = aviso.titulo || '';
        elTitulo.hidden = !aviso.titulo;
        elCuerpo.innerHTML = aviso.html || '';
        if (!ventana.open) ventana.showModal();
    }

    function abrir(clave) {
        if (registro[clave]) { mostrar(registro[clave]); return; }
        var boton = document.querySelector('[data-info="' + clave + '"]');
        if (boton) mostrar(contenidoDe(boton));
    }

    document.addEventListener('click', function (e) {
        var boton = e.target.closest && e.target.closest('[data-info], [data-info-texto]');
        if (!boton) return;
        var aviso = contenidoDe(boton);
        if (!aviso) {
            // Un aviso sin contenido es un error de quien escribio la pagina,
            // y en silencio no se descubre nunca.
            console.warn('aviso.js: no hay contenido para', boton.getAttribute('data-info'));
            return;
        }
        e.preventDefault();
        mostrar(aviso);
    });

    function prepararBotones() {
        Array.prototype.forEach.call(document.querySelectorAll('[data-info], [data-info-texto]'), function (b) {
            if (!b.hasAttribute('aria-label') && !b.textContent.trim()) {
                b.setAttribute('aria-label', b.getAttribute('data-info-titulo') || 'Mas información');
            }
            b.classList.add('btn-info');
            if (!b.innerHTML.trim()) b.innerHTML = ICONO;
        });
    }

    window.sbAviso = {
        abrir: abrir,
        registrar: function (clave, aviso) { registro[clave] = aviso; }
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', prepararBotones);
    else prepararBotones();
})();
