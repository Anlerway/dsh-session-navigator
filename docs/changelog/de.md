Versionshinweise: V1.4.0

Wichtigste Änderungen

* Über der Unterhaltung gibt es jetzt eine Sitzungsleiste; sie arbeitet zunächst wie Browser-Tabs, was den Wechsel zwischen Sitzungen erleichtert, und zeigt außerdem an, ob eine Sitzung läuft

* Das Overlay-Panel lässt sich durch Ziehen an Kanten und Ecken skalieren und mit einem Klick maximieren

* Die Suche in der Seitenleiste findet jetzt auch Ordner und Arbeitsbereiche, nicht nur Sitzungen

* Ordner- und Arbeitsbereichszeilen zeigen die Zeit ihrer neuesten Sitzung

* Der Leitfaden beim ersten Start hat einen neuen Abschnitt zur Sitzungsleiste

* Die Hintergrundbilder des eigenständigen Fensters können jetzt die lokale Wallpaper-Engine-Bibliothek dieses PCs direkt lesen, und die Wiedergabe wurde mehrfach optimiert

* Unter „Größe auf der Platte“ gibt es jetzt einen farbig segmentierten Balken und eine Legende nach Typ, und auch das Leeren des Caches sowie die Datenmigration wurden verbessert

Details

Neu

* Sitzungsleiste (standardmäßig aus): zeigt zuletzt verwendete Sitzungen (Modus „Zuletzt verwendet“) oder die in diesem Fenster geöffneten Sitzungen (Modus „In diesem Fenster geöffnet“); ein langsam pulsierender Punkt bedeutet läuft, ein schnelles orangefarbenes Pulsieren wartet auf Freigabe, Grün bedeutet beendet

* Der Leitfaden beim ersten Start hat einen Schritt zur Sitzungsleiste, in dem sie sich direkt einschalten lässt; wer den Leitfaden in 1.3.0 abgeschlossen hat, bekommt diesen Schritt nachgereicht

* Manuelles Skalieren des Panels: Alle acht Kanten und Ecken lassen sich ziehen, die Titelleiste verschiebt das Panel, und die Schaltfläche in der Titelleiste maximiert es; ein Doppelklick stellt die Standardgröße wieder her, ein Doppelklick im maximierten Zustand die vorherige Größe

* Die Suche in der Seitenleiste umfasst jetzt Ordner, Arbeitsbereiche und Verknüpfungen: Ordner und Arbeitsbereiche werden über Namen oder Pfad gefunden, eine Verknüpfung über ihr Ziel, und eine passende Sitzung behält ihre übergeordneten Ordner in den Ergebnissen

* Wallpaper-Engine-Hintergrundquelle: nicht mehr vom Plugin dsh-plugin-wallpaper-engine abhängig; unter Windows wird die lokale Wallpaper-Engine-Bibliothek direkt gelesen. Standardmäßig folgt sie dem gerade angezeigten Hintergrund der Software, in der Auswahlleiste in den Einstellungen lässt sich aber auch frei wählen; unterstützt werden Videos, Szenen und Web-Hintergründe

* Startbeschleunigung: Wenn Hintergrundschalter und Startbeschleunigung aktiv sind und tatsächlich ein Hintergrund angewendet ist, wärmt das Plugin das eigenständige Fenster beim Start im Hintergrund vor und behält den Hintergrundprozess nach dem Schließen des Fensters

* Unter „Größe auf der Platte“ erscheinen jetzt ein farbiger Kategoriebalken und eine Legende, die die Größe sechs Kategorien zuordnen: Laufzeit, Cache, Notwendige Dateien, Papierkorb, Hintergrundbilder und Sonstiges

* Beim Leeren des Caches, während das eigenständige Fenster geöffnet ist oder vorgewärmt wird, kann man auf „Electron beenden und leeren“ klicken, um den Prozess des eigenständigen Fensters zu beenden und anschließend diesen Cache zu löschen

* Neu sind die optionale WebWallGL-Laufzeitumgebung, die Einstellung „Bildrate begrenzen“ und die Option „Bei Akkubetrieb pausieren“

Verbessert

* Nach dem Öffnen der Suche in der Seitenleiste steht der Cursor sofort im Eingabefeld

* Ordner- und Arbeitsbereichszeilen zeigen die Zeit ihrer neuesten Sitzung

* Das Panel verliert die festen Voreinstellungen Klein, Mittel, Groß, Extra groß und 50 %–100 %, und alte Voreinstellungen werden nicht mehr gelesen: Sie ziehen das gewünschte Rechteck selbst auf, und „Fest / Prozent“ in den Einstellungen entscheidet nur, wie dieses Rechteck dem Fenster folgt

* Neue Standardwerte für Hintergründe sind Unschärfe 0, Milchglas 40 und Abdunklung 0, klarer als zuvor Milchglas 60 und Abdunklung 10; gespeicherte Werte bleiben unverändert

* Die Bestätigungszeile für Migrieren / Wiederherstellen des Datenverzeichnisses steht jetzt über „Größe auf der Platte“, damit sie leichter zu erreichen ist

* „Nach Updates suchen“ fragt jetzt im Hintergrund des Plugins die neueste veröffentlichte Version in der offiziellen npm-Registry ab und ist nicht mehr von GitHub-API-Kontingenten betroffen

Behoben

* Beim Öffnen des Overlay-Panels flackert nichts mehr, während Position und Größe korrigiert werden

* Behebt das Zurückrollen von Datenverzeichnismigrationen mit EBUSY, wenn Chromium Dateien wie Cookies geöffnet hält

* Wenn eine Migration fehlschlägt, löscht das Rollback jetzt die von diesem Versuch bereits ins Ziel kopierten Teile, sodass keine halbe Kopie zurückbleibt
