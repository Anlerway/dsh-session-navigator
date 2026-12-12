Versionshinweise: V1.3.0

Wichtigste Änderungen

* Eine dritte Öffnungsart ist hinzugekommen: die rechte Seitenleiste
* Eine vom Plugin selbst gezeichnete Seitenleiste ist neu, jederzeit umschaltbar, mit Baumansicht zum Aufklappen von Ordnern
* Ein Leitfaden für die erste Verwendung ist neu
* Die Detailspalte hat eine neue „Karten“-Form, verschiebbar und skalierbar
* Einige Kompatibilitätskorrekturen für 0.3.0-rc.1, weiterhin wird auch die ältere Version 0.2.2 unterstützt

Details

Neu

* Andocken an der rechten Seitenleiste (Einstellungen → Öffnungsart → Rechte Seitenleiste)
* Seitenleiste mit Sitzungsbaum: die aktuelle Sitzung und ihre übergeordneten Ebenen sind mit hellen und dunklen Hintergründen markiert, Arbeitsbereiche und angeheftete Ordner haben jeweils ein eigenes Symbol; der Kopf des Baums behält die Schaltfläche zurück zur nativen Seitenleiste sowie das Ansichtsmenü des Hosts (Sitzungsbaum / flache Liste, archiviert ausgeblendet / alle / nur archiviert)
* Sechsschrittiger Leitfaden bei der ersten Verwendung: Willkommen, Standard-Öffnungsart, Position des Einstiegs, Seitenleiste, Umschalten
* Zwei Zustände der Detailspalte: Spalte und Karte. Die Karte lässt sich verschieben und skalieren, Position und Größe werden in layout geschrieben

Verbessert

* „Im Explorer anzeigen“ startet nicht mehr jedes Mal powershell kalt, sondern läuft über einen bereits vorgewärmten dauerhaften Prozess
* Die Abhängigkeit des Plugins vom Host ist lockerer geworden: Als erforderliche Dienste bleiben nur slots, locale, uiWorkspace und uiSession, während shortcuts, sessions, hostBridge, sidebarRight und Ähnliches jetzt nur abgefragt werden

Behoben

* Beim Umbenennen einer Sitzung kam immer 400 zurück: „assertStandalone is not defined“
* Beim Verschieben einer Sitzung wurde move-rollback-failed gemeldet
* Sitzungen aus dem Papierkorb verloren nach der Wiederherstellung ihren Namen
* Das eigenständige Fenster ließ sich nicht öffnen: Die Route wird jetzt als anonym deklariert
* Ordner mit doppelter Nummer nutzten das vollbreite „（1）“, was in der englischen Oberfläche störte; jetzt vereinheitlicht auf ASCII " (1)"
