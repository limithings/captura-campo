# Captura de Campo (PWA)

App personal para planta: por cada equipo haces fotos + una nota de voz, se acumulan en una
bandeja, y al final exportas todo en un bloque `.zip`. Ese `.zip` se lo pasas luego a Vega o a
Claude para transcribir y volcar a Obsidian. La app NO hace esa parte: termina en el `.zip`.

## Qué hace

- Campo "Equipo": pones el nombre (texto libre, ej. `Centrifuga 1` o `52-BB-200`).
- Fotos: abres la cámara y disparas las que quieras del mismo equipo (miniaturas, borrables).
- Nota de voz: grabar / pausa / reanudar / parar. Puede ser larga (graba en Opus, por trozos,
  no se come la memoria). Muestra duración y tamaño en vivo.
- "Guardar captura": la mete en la bandeja y limpia para el siguiente equipo.
- Bandeja: lista de capturas pendientes, borrables una a una.
- "Exportar bloque (.zip)": genera el `.zip` con una carpeta por equipo.

## Estructura del .zip

```
captura_2026-06-09_1430/
  LEEME.txt
  Centrifuga_1_001/
    meta.json            (equipo, fecha, nº fotos, formato y duración del audio)
    fotos/
      foto_01.jpg
      foto_02.jpg
    voz.webm
  Bomba_lodos_002/
    ...
```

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
- `zip.js` — generador de .zip propio (sin dependencias, offline).
- `manifest.json` / `sw.js` / `icon.svg` — para instalarla y que funcione sin internet.

## Notas

- Todo es local: las capturas viven en el almacenamiento del navegador hasta que exportas.
  Si borras los datos del navegador o desinstalas, se pierden las capturas no exportadas.
- Exporta el bloque al final de cada ronda y guárdalo / pásalo a procesar.
