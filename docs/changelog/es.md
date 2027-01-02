Notas de la versión: V1.5.0

Asegúrate de que DSH sea la versión 0.4.0-rc.1 o superior. Forzar la instalación en una versión anterior de DSH puede provocar que algunas funciones no funcionen correctamente.

Cambios principales

* La búsqueda recibe una gran mejora y muestra resultados más claros: en la barra lateral, las coincidencias en el contenido de una sesión permiten saltar directamente al punto indicado. Ahora se pueden buscar de forma combinada carpetas, espacios de trabajo, contenido de sesiones, títulos de sesión, notas, etiquetas y rutas de espacios de trabajo; el contenido de las sesiones ya usa el índice oficial de DSH (requiere DSH 0.4.0-rc.1 o posterior)
* La eliminación añade «Eliminar directamente» para saltar la papelera; la eliminación permanente se realiza mediante la API oficial de DSH (requiere 0.4.1-alpha.2 o posterior; ya está adaptada de antemano y mantiene la compatibilidad con 0.4.0)
* Ajustes de interfaz en varios puntos para alinearse con el estilo oficial
* Algunas interfaces pasan a usar llamadas oficiales y se elimina la compatibilidad con versiones anteriores

Detalles

Novedades

* El cuadro de confirmación de eliminación añade la casilla «Eliminar directamente»
* Ajustes › Menú contextual de sesión añade la opción “Ocultar el botón «Eliminar» oficial de DSH”, activada de forma predeterminada (requiere DSH 0.4.1-alpha.2 o posterior); oculta el botón oficial Eliminar en el menú contextual de sesión de DSH
* Los resultados de búsqueda de sesiones añaden tarjetas en la barra lateral que permiten saltar a un punto concreto de la sesión y lo marcan con un parpadeo
* Las entradas del complemento «Mostrar en el explorador de sesiones» y «Eliminar» en el menú contextual de sesión de DSH pasan a usar los elementos nativos del anfitrión, colocadas después de «Archivar» y con los estilos y la navegación por teclado del anfitrión; en versiones anteriores de DSH se vuelve a las ranuras originales
* Las confirmaciones y avisos de eliminación pasan a usar los diálogos nativos Modal / de confirmación de riesgo de DSH; si el anfitrión no los ofrece, se usan los diálogos propios del complemento

Mejoras

* La búsqueda de contenido la proporciona el índice oficial de DSH: se muestran extractos y resaltados y, mientras el índice se completa, se muestran primero los resultados existentes y se continúa la búsqueda automáticamente; el antiguo interruptor de índice, las acciones de reconstrucción y borrado de los ajustes y la caché del índice de contenido del complemento se eliminan en consecuencia
* Al abrir una carpeta, un espacio de trabajo o un acceso directo a un directorio desde la búsqueda del panel flotante, se borra la consulta y se va a esa ubicación
* Al hacer clic en un resultado de carpeta o de espacio de trabajo en la búsqueda de la barra lateral, se vuelve al árbol, se despliega la ruta y se centra el destino
* Mover entre espacios de trabajo solo cambia la pertenencia al espacio de trabajo y deja el archivo de sesión en su sitio; copiar crea una nueva sesión mediante la interfaz oficial de bifurcación y traslada las anotaciones del complemento a la nueva sesión
* Los resultados de la eliminación en lote y del vaciado de la papelera detallan el error de cada sesión fallida y avisan por separado de las notas o accesos directos del complemento que no se pudieron limpiar
* El catálogo de modelos para los campos de IA se lee ahora del servicio LLM público de DSH, y se elimina la dependencia de varias interfaces privadas del anfitrión

Correcciones

* Corregida la actualización retardada tras fijar o archivar desde la barra lateral
* Corregido el problema que impedía mover sesiones entre distintos espacios de trabajo con la misma ruta
