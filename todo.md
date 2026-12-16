# Pendientes

## Probar en Telegram real

Estas acciones funcionan en las pruebas automáticas, pero falta comprobarlas con el
teléfono, en el grupo con temas. Cada una se escribe dentro del tema de una zona, sin el
código de la zona.

- [ ] `ss`: llega al mismo tema la foto actual de esa zona, y no queda fijada.
- [ ] `up` y `up 3`: la flecha arriba se envía una vez y tres veces a la zona.
- [ ] `down` y `down 3`: la flecha abajo se envía una vez y tres veces a la zona.
- [ ] `ctrlc`: se envía Ctrl+C a la zona e interrumpe lo que esté corriendo en esa
  terminal (por ejemplo, corta una tarea de Claude Code en curso).

Para ver las flechas, la zona debe mostrar algo que se mueva con ellas, por ejemplo una
pregunta de Claude Code con varias opciones. Para `ctrlc`, la zona debe tener una tarea en
curso que se pueda interrumpir sin perder trabajo.

## Probar en el escritorio real (1.14)

- [ ] Al presionar Start con una zona que tiene Telegram, el diálogo "Remote Desktop"
  aparece después de compartir pantalla, y la etiqueta junto a la versión pasa a
  "Remote typing on" al aceptarlo.
- [ ] Si el diálogo queda abierto más de un minuto, la etiqueta no pasa sola a
  "Remote typing off · Allow".

## Por resolver

- [ ] Licencia: el README dice MIT, pero el repo no tiene archivo `LICENSE` y GitHub no
  detecta ninguna. Agregar el archivo o cambiar el README.
- [ ] Rama `feat/mac-self-update` (botón de actualizar en macOS): quedó basada en la 1.11.1
  y su build de prueba falla porque `GH_TOKEN` está definido para todo el workflow.
  Rebasarla sobre main y arreglar el workflow, o descartarla.
- [ ] Quitar el bloque `"pnpm".onlyBuiltDependencies` de `electron/package.json`: pnpm 12 ya
  no lo lee (lo reemplaza `electron/pnpm-workspace.yaml`).
