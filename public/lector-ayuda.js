// La explicacion de como se navega el lector, en un solo lugar.
//
// La usan CUATRO pantallas: los dos lectores (/escuela/manual/lector.js y
// /tu-identidad-en-el-cielo/ebook/lector.js, que son dos copias del mismo
// lector) y las dos paginas de entrada, por el boton (i) de aviso.js. Si el
// texto o el dibujo vivieran en cada una, serian cuatro copias que se
// desincronizan en el primer cambio de un gesto.
//
// El dibujo trae su propio <style> ADENTRO del <svg>, y es a proposito: el
// lector tiene su paleta (papel/tinta) y el sitio la suya (oscura), asi que no
// hay una hoja de estilos compartida donde poner la animacion. Todo el dibujo
// se pinta con currentColor, de modo que hereda el color del texto de donde
// caiga y se lee igual en papel, en noche y en el sitio.
(function () {
    'use strict';

    // Las tres posiciones del dedo coinciden con las zonas reales del lector:
    // el clic se reparte en 30% / 40% / 30% del ancho (ver lector.js).
    function diagrama() {
        return '' +
'<svg class="ay-fig" viewBox="0 0 320 206" role="img" aria-label="Esquema de la pantalla del lector: el borde izquierdo vuelve, el centro abre el menu y el borde derecho sigue.">' +
'<style>' +
'.ay-fig{display:block;width:100%;height:auto}' +
'.ay-fig .ay-marco{fill:none;stroke:currentColor;stroke-width:1;stroke-opacity:.3}' +
'.ay-fig .ay-linea{stroke:currentColor;stroke-width:1;stroke-opacity:.16}' +
'.ay-fig .ay-zona{stroke:currentColor;stroke-width:1;stroke-opacity:.3;stroke-dasharray:3 5}' +
'.ay-fig .ay-barra{opacity:.42}' +
'.ay-fig .ay-barra line{stroke:currentColor;stroke-width:1.7;stroke-linecap:round}' +
'.ay-fig .ay-barra circle{fill:currentColor}' +
'.ay-fig .ay-barra rect{fill:currentColor}' +
'.ay-fig .ay-hoja rect{fill:currentColor;fill-opacity:.15}' +
'.ay-fig .ay-rotulo{fill:currentColor;fill-opacity:.55;font-size:11.5px;font-weight:500;letter-spacing:.1em}' +
'.ay-fig .ay-dedo{transform:translate(160px,112px)}' +
'.ay-fig .ay-punto{fill:currentColor;fill-opacity:.72}' +
'.ay-fig .ay-onda{fill:none;stroke:currentColor;stroke-width:1.4;stroke-opacity:0}' +
'.ay-fig .ay-dedo{animation:ay-dedo 7s linear infinite}' +
'.ay-fig .ay-onda{animation:ay-onda 7s linear infinite}' +
'.ay-fig .ay-hoja{animation:ay-hoja 7s linear infinite}' +
'.ay-fig .ay-barra{animation:ay-barra 7s linear infinite}' +
'@keyframes ay-dedo{' +
'0%,2%{transform:translate(55px,112px) scale(.9);opacity:0}' +
'5%{transform:translate(55px,112px) scale(1);opacity:1}' +
'9%{transform:translate(55px,112px) scale(.72)}' +
'13%,22%{transform:translate(55px,112px) scale(1)}' +
'30%{transform:translate(264px,112px) scale(1)}' +
'34%{transform:translate(264px,112px) scale(.72)}' +
'38%,47%{transform:translate(264px,112px) scale(1)}' +
'55%{transform:translate(160px,112px) scale(1)}' +
'59%{transform:translate(160px,112px) scale(.72)}' +
'63%,92%{transform:translate(160px,112px) scale(1);opacity:1}' +
'100%{transform:translate(160px,112px) scale(1);opacity:0}}' +
'@keyframes ay-onda{' +
'0%,8%{transform:scale(.7);stroke-opacity:0}' +
'9%{transform:scale(.8);stroke-opacity:.5}' +
'17%{transform:scale(2.5);stroke-opacity:0}' +
'18%,33%{transform:scale(.7);stroke-opacity:0}' +
'34%{transform:scale(.8);stroke-opacity:.5}' +
'42%{transform:scale(2.5);stroke-opacity:0}' +
'43%,58%{transform:scale(.7);stroke-opacity:0}' +
'59%{transform:scale(.8);stroke-opacity:.5}' +
'67%{transform:scale(2.5);stroke-opacity:0}' +
'68%,100%{transform:scale(.7);stroke-opacity:0}}' +
'@keyframes ay-hoja{' +
'0%,8%{transform:translate(0,0);opacity:1}' +
'11%{transform:translate(16px,0);opacity:.25}' +
'12%{transform:translate(-4px,0);opacity:.25}' +
'16%,33%{transform:translate(0,0);opacity:1}' +
'36%{transform:translate(-16px,0);opacity:.25}' +
'37%{transform:translate(4px,0);opacity:.25}' +
'41%,100%{transform:translate(0,0);opacity:1}}' +
'@keyframes ay-barra{0%,57%{opacity:.42}62%,80%{opacity:1}86%,100%{opacity:.42}}' +
'@media (prefers-reduced-motion:reduce){.ay-fig *{animation:none !important}}' +
'</style>' +
'<rect class="ay-marco" x="11" y="9" width="298" height="162" rx="11"/>' +
'<line class="ay-linea" x1="11" y1="42" x2="309" y2="42"/>' +
'<g class="ay-barra">' +
'<line x1="25" y1="22" x2="41" y2="22"/><line x1="25" y1="26" x2="41" y2="26"/><line x1="25" y1="30" x2="35" y2="30"/>' +
'<rect x="134" y="24" width="52" height="3" rx="1.5"/>' +
'<circle cx="240" cy="26" r="2.6"/><circle cx="256" cy="26" r="2.6"/><circle cx="272" cy="26" r="2.6"/><circle cx="288" cy="26" r="2.6"/>' +
'</g>' +
'<g class="ay-hoja">' +
'<rect x="46" y="62" width="228" height="4" rx="2"/>' +
'<rect x="46" y="76" width="228" height="4" rx="2"/>' +
'<rect x="46" y="90" width="210" height="4" rx="2"/>' +
'<rect x="46" y="104" width="228" height="4" rx="2"/>' +
'<rect x="46" y="118" width="196" height="4" rx="2"/>' +
'<rect x="46" y="132" width="228" height="4" rx="2"/>' +
'<rect x="46" y="146" width="150" height="4" rx="2"/>' +
'</g>' +
'<line class="ay-zona" x1="100" y1="48" x2="100" y2="166"/>' +
'<line class="ay-zona" x1="220" y1="48" x2="220" y2="166"/>' +
'<text class="ay-rotulo" x="55" y="192" text-anchor="middle">volver</text>' +
'<text class="ay-rotulo" x="160" y="192" text-anchor="middle">menú</text>' +
'<text class="ay-rotulo" x="264" y="192" text-anchor="middle">seguir</text>' +
'<g class="ay-dedo"><circle class="ay-onda" cx="0" cy="0" r="10"/><circle class="ay-punto" cx="0" cy="0" r="7"/></g>' +
'</svg>';
    }

    function item(titulo, cuerpo) {
        return '<p class="ay-item"><strong>' + titulo + '</strong> ' + cuerpo + '</p>';
    }

    // op.libro: como se lo nombra en el texto ("el manual" / "el libro").
    // op.bloques: si el indice esta agrupado en bloques (solo el manual).
    function html(op) {
        op = op || {};
        var libro = op.libro || 'el libro';
        var indice = op.bloques
            ? 'Es el primer botón de arriba a la izquierda. Están los cuatro bloques y, en cada capítulo, sus temas: la flechita los abre.'
            : 'Es el primer botón de arriba a la izquierda. Están los capítulos y, adentro de cada uno, sus temas: la flechita los abre.';
        return '' +
            '<figure class="ay-diagrama">' + diagrama() + '</figure>' +
            '<div class="ay-lista">' +
            item('Pasar de página.', 'Tocá el borde derecho para seguir y el izquierdo para volver. En la computadora también andan las flechas, la barra espaciadora y la rueda del mouse.') +
            item('El menú.', 'Tocá el centro de la pantalla, dejá el dedo apoyado un instante o deslizá hacia abajo. En la computadora alcanza con mover el mouse. Se va solo al rato, para no estorbar.') +
            item('El índice.', indice) +
            item('El tamaño de la letra.', 'Los dos botones con una A, uno chico y uno grande: cinco tamaños. Queda guardado para la próxima vez.') +
            item('Papel o noche.', 'El círculo mitad lleno cambia el fondo. Arranca como lo tenga configurado tu teléfono o tu computadora.') +
            item('Pantalla completa.', 'El botón de las cuatro esquinas. En pantallas angostas no aparece.') +
            item('Dónde quedaste.', 'Se guarda solo: cuando volvés, ' + libro + ' se abre en la página donde lo dejaste.') +
            item('Salir.', 'La cruz, o la tecla Escape.') +
            '</div>';
    }

    window.LectorAyuda = { titulo: 'Cómo se lee', diagrama: diagrama, html: html };
})();
