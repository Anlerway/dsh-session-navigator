Versionshinweise: V1.5.0

Stelle sicher, dass DSH mindestens Version 0.4.0-rc.1 ist. Wird dieses Release auf einem älteren DSH zwangsweise installiert, können Funktionen fehlerhaft sein.

Wichtigste Änderungen

* Die Suche wurde deutlich ausgebaut und zeigt Ergebnisse übersichtlicher: Treffer im Sitzungsinhalt lassen sich in der Seitenleiste direkt an die gewünschte Stelle springen. Gesucht werden kann jetzt gemischt über Ordner, Arbeitsbereiche, Sitzungsinhalte, Sitzungstitel, Notizen, Tags und Arbeitsbereichspfade; Sitzungsinhalte nutzen nun den offiziellen Index von DSH (erfordert DSH 0.4.0-rc.1 oder neuer)
* Beim Löschen gibt es jetzt „Direkt löschen“, um den Papierkorb zu überspringen; das endgültige Löschen läuft über die offizielle API von DSH (erfordert 0.4.1-alpha.2 oder neuer; dies ist bereits vorab unterstützt, und 0.4.0 bleibt kompatibel)
* Anpassungen an mehreren Stellen der Benutzeroberfläche, um dem offiziellen Stil zu entsprechen
* Einige Schnittstellen rufen jetzt die offiziellen APIs auf; die Kompatibilität mit älteren Versionen wurde entfernt

Details

Neu

* Der Löschbestätigungsdialog hat jetzt ein Kontrollkästchen „Direkt löschen“
* Unter Einstellungen › Sitzungskontextmenü gibt es jetzt den Schalter »DSH-eigenes „Löschen“ ausblenden«, standardmäßig aktiviert (erfordert DSH 0.4.1-alpha.2 oder neuer); er blendet den offiziellen Löschen-Button im Sitzungskontextmenü von DSH aus
* Sitzungssuchergebnisse zeigen jetzt Karten in der Seitenleiste an, die an eine bestimmte Stelle der Sitzung springen und diese mit einem blinkenden Marker hervorheben
* Die Einträge des Plugins „Im Sitzungs-Explorer zeigen“ und „Löschen“ im Sitzungskontextmenü von DSH verwenden jetzt native Menüeinträge des Hosts. Sie stehen nach „Archivieren“ und übernehmen Stil und Tastaturnavigation des Hosts; ältere DSH-Versionen fallen auf die ursprünglichen Plätze zurück
* Löschbestätigungen und Hinweise verwenden jetzt die nativen Dialoge Modal / Risikobestätigung von DSH; bietet der Host sie nicht an, kommen die Dialoge des Plugins zum Einsatz

Verbessert

* Die Inhaltssuche liefert der offizielle Index von DSH: Auszüge und Hervorhebungen werden angezeigt, während der Index noch vervollständigt wird, erscheinen zuerst die vorhandenen Treffer und die Suche wird automatisch fortgesetzt; der bisherige Schalter für den Index, die Aktionen zum Neuaufbauen und Leeren in den Einstellungen sowie der Cache für den Inhaltsindex des Plugins entfallen
* Wird in der Suche des schwebenden Fensters ein Ordner, ein Arbeitsbereich oder eine Verknüpfung zu einem Verzeichnis geöffnet, wird die Suchanfrage geleert und direkt zu diesem Ort gewechselt
* Ein Klick auf ein Ordner- oder Arbeitsbereich-Ergebnis in der Seitenleiste kehrt zum Baum zurück, klappt den Pfad auf und fokussiert das Ziel
* Beim Verschieben zwischen Arbeitsbereichen ändert sich nur die Zugehörigkeit zum Arbeitsbereich; die Sitzungsdatei bleibt am ursprünglichen Ort. Beim Kopieren wird über die offizielle Fork-Schnittstelle eine neue Sitzung erstellt und die Annotationen des Plugins werden in die neue Sitzung übernommen
* Die Ergebnisse von Löschen in Stapeln und Leeren des Papierkorbs listen nun für jede fehlgeschlagene Sitzung die Fehlermeldung auf und weisen getrennt auf Notizen oder Verknüpfungen des Plugins hin, die nicht aufgeräumt werden konnten
* Der Modellkatalog für KI-Felder wird jetzt vom öffentlichen LLM-Dienst von DSH gelesen; die Abhängigkeiten von mehreren privaten Host-Schnittstellen entfallen

Behoben

* Verzögerte Aktualisierung nach dem Anheften oder Archivieren in der Seitenleiste wurde behoben
* Sitzungen lassen sich jetzt zwischen verschiedenen Arbeitsbereichen mit demselben Pfad verschieben
