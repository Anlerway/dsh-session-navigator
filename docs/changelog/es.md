Notas de la versión: V1.3.0

Cambios principales

* Se añade una tercera forma de abrir: «barra lateral derecha»
* Se añade una barra lateral dibujada por el propio plugin, conmutable en todo momento, con soporte de visualización en árbol de carpetas
* Guía de uso en el primer uso
* La barra de detalles añade la forma «tarjeta», que se puede arrastrar y redimensionar
* Algunas correcciones de compatibilidad con la versión 0.3.0-rc.1, y sigue soportando la versión antigua 0.2.2

Detalles

Novedades

* Acoplamiento en la barra derecha (Ajustes → Forma de abrir → Barra derecha)
* Barra lateral del árbol de sesiones: la sesión actual y sus superiores se marcan con fondo de distinta intensidad; el espacio de trabajo y las carpetas fijadas tienen cada uno su icono; la cabecera del árbol conserva el botón para volver a la barra lateral nativa, así como el menú de vistas del propio host (árbol de sesiones / lista plana, archivo oculto / todo / solo archivados)
* Guía de seis pasos para el primer uso: bienvenida, forma de abrir predeterminada, ubicación de la entrada, barra lateral, cómo cambiar
* Dos estados de la barra de detalles: columna y tarjeta. La tarjeta se puede arrastrar y redimensionar; su posición y su tamaño se guardan en layout

Mejoras

* «Mostrar en el Explorador» ya no arranca powershell en frío cada vez, sino que recurre a un proceso residente ya precalentado
* La dependencia del plugin respecto al host se vuelve más blanda: los servicios obligatorios se reducen a slots, locale, uiWorkspace, uiSession; shortcuts, sessions, hostBridge, sidebarRight y similares pasan a detectarse

Correcciones

* El problema de que renombrar una sesión siempre devolviera 400: «assertStandalone is not defined»
* Mover una sesión daba move-rollback-failed
* Las sesiones de la papelera perdían su nombre tras restaurarse
* La ventana independiente no se abría: la ruta pasa a declararse como anónima
* Las carpetas con nombre duplicado numerado usaban «（1）» de ancho completo, lo que resulta chocante en la interfaz en inglés; se unifica a ASCII « (1)»
