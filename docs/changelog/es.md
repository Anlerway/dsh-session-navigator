Notas de la versión: V1.3.1

Cambios principales

* La conversación ahora tiene una barra de pestañas arriba; empieza funcionando como las pestañas del navegador, lo que facilita cambiar de sesión y además muestra si una sesión está en marcha

* El panel superpuesto se puede redimensionar arrastrando sus bordes y esquinas, y maximizar con un clic

* La búsqueda de la barra lateral ahora encuentra carpetas y espacios de trabajo, no solo sesiones

* Las filas de carpetas y espacios de trabajo muestran la hora de su sesión más reciente

* La guía de primer uso incluye una sección nueva sobre la barra de pestañas

* Los fondos de la ventana independiente ahora pueden leer directamente los fondos de Wallpaper Engine de este equipo, y la reproducción de fondos ha recibido varias optimizaciones

* «Tamaño en disco» añade una barra segmentada de colores y una leyenda por tipo, y también se han mejorado la limpieza de la caché y la migración de datos

Detalles

Novedades

* Barra de pestañas (desactivada por defecto): muestra las sesiones usadas recientemente (modo «Usadas recientemente») o las abiertas en esta ventana (modo «Abiertas en esta ventana»); un punto que late despacio indica que está en marcha, un parpadeo naranja rápido que espera tu aprobación y el verde que ha terminado

* La guía de primer uso tiene un paso sobre la barra de pestañas donde puedes activarla directamente; quienes completaron la guía de 1.3.0 reciben este paso

* Redimensionado manual del panel: se pueden arrastrar los ocho bordes y esquinas, arrastrar la barra de título para moverlo y usar el botón de la barra de título para maximizarlo; el doble clic restaura el tamaño por defecto y, maximizado, el tamaño anterior

* La búsqueda de la barra lateral cubre ahora carpetas, espacios de trabajo y accesos directos: las carpetas y los espacios de trabajo coinciden por nombre o ruta, un acceso directo por su destino, y una sesión encontrada conserva sus carpetas padre en los resultados

* Fuente de fondos de Wallpaper Engine: ya no depende del complemento dsh-plugin-wallpaper-engine; en Windows lee directamente la biblioteca local de Wallpaper Engine. De forma predeterminada sigue el fondo que muestra la aplicación en ese momento, y también se puede elegir libremente en la barra de selección de los ajustes; admite vídeo, escena y web

* Mejora del inicio: cuando el interruptor de fondos y la Mejora del inicio están activados y hay un fondo realmente aplicado, el complemento precalienta la ventana independiente en segundo plano al iniciarse y conserva el proceso en segundo plano después de cerrar la ventana

* «Tamaño en disco» añade una barra de categorías de colores y una leyenda debajo, con el tamaño de seis categorías: Entorno de ejecución, Caché, Archivos esenciales, Papelera, Fondos de pantalla y Otros

* Al vaciar la caché con la ventana independiente abierta o precalentándose, se puede hacer clic en «Cerrar Electron y vaciar» para salir del proceso de la ventana independiente y después borrar esa caché

* Se añaden el Entorno de ejecución WebWallGL opcional, el ajuste «Límite de fotogramas» y la opción «Pausar con batería»

Mejoras

* Al abrir la búsqueda de la barra lateral, el cursor entra directamente en el campo

* Las filas de carpetas y espacios de trabajo muestran la hora de su sesión más reciente

* El panel pierde los preajustes fijos Pequeño, Mediano, Grande, Muy grande y 50 %–100 %, y los preajustes antiguos ya no se leen: arrastras el rectángulo que quieras, y «Fijo / Porcentaje» en los ajustes solo decide cómo sigue ese rectángulo a la ventana

* Los nuevos valores predeterminados de apariencia son desenfoque 0, escarcha 40 y oscurecimiento 0, más nítidos que los anteriores escarcha 60 y oscurecimiento 10; los valores guardados no cambian

* La fila de confirmación para migrar / restaurar el directorio de datos ahora está encima de «Tamaño en disco», para que sea más fácil de alcanzar

* «Buscar actualizaciones» ahora consulta en segundo plano en el registro oficial de npm la última versión publicada, sin verse afectado por las cuotas de la API de GitHub

Correcciones

* Al abrir el panel superpuesto ya no parpadea mientras se corrigen su posición y su tamaño

* Corrige que las migraciones del directorio de datos reviertan con EBUSY cuando Chromium retiene archivos como Cookies

* Si la migración falla, la reversión ahora elimina lo que este intento ya copió al destino, sin dejar una copia a medias
