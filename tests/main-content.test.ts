import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

const window = new Window();
const { findMainContent } = await import("../src/content/main-content.ts");

const prose = (n: number) =>
  Array.from({ length: n }, (_, i) => `<p>La ciudad tiene un puerto antiguo, ${i} plazas grandes y una catedral del siglo doce que recibe visitas todo el año.</p>`).join("");

test("on a Wikipedia-shaped page the article body is the main content, not the sidebars around it", () => {
  const document = window.document;
  document.body.innerHTML = `
    <header><nav><a href="/">Portada</a> <a href="/azar">Página aleatoria</a></nav></header>
    <nav id="mw-panel"><ul><li><a href="/a">Ayuda</a></li><li><a href="/b">Comunidad</a></li></ul>
      <p>Este menú lateral tiene un párrafo largo de enlaces y avisos que no son el artículo.</p></nav>
    <main id="content">
      <h1>Ciudad</h1>
      <div class="vector-column-end"><p><a href="/1">Lo que enlaza aquí</a> <a href="/2">Cambios relacionados</a> <a href="/3">Subir archivo</a></p></div>
      <div id="mw-content-text">
        <table class="infobox"><tr><td>Población: 120 000</td></tr></table>
        ${prose(8)}
        <h2>Véase también</h2><ul><li><a href="/x">Puerto</a></li></ul>
      </div>
    </main>
    <footer><p>El texto está disponible bajo la licencia Creative Commons, y pueden aplicarse cláusulas adicionales.</p></footer>`;
  assert.equal(findMainContent(document as unknown as Document)?.id, "mw-content-text");
});

test("a page with too little prose has no main content to put first", () => {
  const document = window.document;
  document.body.innerHTML = `<nav><a href="/">Inicio</a></nav><div id="app"><p>Hola, bienvenido a la tienda en línea.</p></div>`;
  assert.ok(findMainContent(document as unknown as Document) === null, "a short page should give no main content");
});
