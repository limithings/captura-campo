# Captura de Campo (PWA)

App personal universal: por cada cosa (equipo de planta, planta del jardín, plato de cocina,
o cualquier tema) eliges un **experto/contexto**, le pones nombre, y le añades fotos + nota de
voz + texto. Se acumulan en una bandeja y exportas **un ZIP por experto**. Ese ZIP se lo pasas
luego a Vega o a Claude para transcribir y volcar a Obsidian en su bóveda. La app NO hace esa
parte: termina en el ZIP.

## Qué hace

- **Experto / contexto**: desplegable (NEXO, SILVANUS, APICIO... + "Otro" libre). Decide a qué
  bóveda va. El catálogo está en `expertos.json` (para añadir uno: edita el JSON y sube CACHE en
  `sw.js`).
- **Asunto**: el nombre de la cosa. La etiqueta se adapta (Planta / Plato / Equipo / Proyecto...).
- **Nota de texto**: apuntes rápidos escritos (opcional) → `nota.txt`.
- **Fotos**: cámara o galería del móvil (varias del mismo asunto, miniaturas borrables).
- **Nota de voz**: grabar / pausa / reanudar / parar. Puede ser larga (Opus por trozos, no se
  come la memoria). Muestra duración y tamaño en vivo.
- **GPS** (opcional): adjunta la ubicación a la captura.
- **Guardar captura**: la mete en la bandeja. Se pueden **editar** después.
- **Bandeja**: agrupa las capturas por experto. Cada grupo tiene su botón **Exportar** → un ZIP
  por contexto, así no exportas todo de golpe y cada ZIP ya va a su bóveda.

## Estructura del ZIP (uno por experto)

```
SILVANUS_2026-06-16_1850/
  INDICE.md              (resumen de TODO el bloque: tabla de capturas — leer esto primero)
  Nectarino_001/
    meta.json            (experto, asunto, fecha, nota, fotos, audio, gps)
    nota.txt             (texto escrito, si lo hay)
    fotos/
      foto_01.jpg
    voz.webm             (nota de voz, si la hay)
  Buganvilla_002/
    ...
```

El `INDICE.md` es la clave: Vega o Claude leen ese único archivo y saben repartir todo el bloque
a la bóveda del experto sin abrir nada más.

## Cómo usarla en el móvil

La cámara y el micro del navegador necesitan "contexto seguro" (HTTPS o localhost). Opciones:

1. **Recomendada (móvil real):** subir esta carpeta a un hosting estático gratis con HTTPS
   (Netlify, Vercel, GitHub Pages). Abres la URL en el móvil y la instalas (Chrome: menú →
   "Añadir a pantalla de inicio"). Las capturas se quedan SOLO en el móvil (IndexedDB); a la
   web no se sube nada de lo que grabas.

2. **Prueba en PC:** servir la carpeta y abrir en el navegador:
   ```
   python -m http.server 8772 --directory "C:\para android\CapturaCampo"
   ```
   y entrar a `http://localhost:8772`.

## Archivos

- `index.html` / `styles.css` / `app.js` — la app.
- `expertos.json` — catálogo de expertos/contextos del desplegable (editable).
- `zip.js` — generador de .zip propio (sin dependencias, offline).
- `manifest.json` / `sw.js` / `icon.svg` — para instalarla y que funcione sin internet.

## Notas

- Todo es local: las capturas viven en el almacenamiento del navegador hasta que exportas.
  Si borras los datos del navegador o desinstalas, se pierden las capturas no exportadas.
- Exporta el bloque al final de cada ronda y guárdalo / pásalo a procesar.
