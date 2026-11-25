# Changelog

## 0.12.0

Testdaten werden realistischer, wiederholbar und entstehen auch ohne den
Editor: Seed und Stichtag je Projekt, Leer-Anteil und Eindeutigkeit je Spalte,
zehn weitere eingebaute Generatoren, Hierarchien, in JSON und XML
verschachtelte Kind-Datensätze, die Dateitypen SQL-Skript und Parquet und eine
Kommandozeile für Terminal und Pipeline; Tabellen lassen sich aus
SQL-Skripten, BigQuery-Schemaexporten und Datendateien importieren, und beim
Umbenennen ziehen die Verweise mit.

Geändertes Verhalten: Primärschlüssel werden eindeutig erzeugt, auch
zusammengesetzte; leere Werte stehen in CSV-Dateien auch mit „Jeden Wert in
doppelte Anführungszeichen setzen“ ohne Anführungszeichen; ein unbekannter
Dateityp bricht den Lauf ab, statt still CSV zu schreiben; und ein
Fremdschlüssel auf die eigene Tabelle ist kein Fehler mehr.

## 0.11.1

Fehlerbehebungen UI

## 0.11.0

Generator-Parameter dürfen statt eines festen Werts andere Spalten derselben
Tabelle als `{spalte}` referenzieren.

## 0.10.0

Eigene Seitenleiste bietet fünf Ansichten für Projekte, Schema, Nachschlagelisten und Generatoren.

## 0.9.0

Eigene Dateigeneratoren (`.filegen`) schreiben die Ausgabedatei komplett selbst,
Dateityp „Temporäre Tabelle“ generiert Datensätze direkt, ohne eine physische Datei anzulegen.
Führende Nachschlagelisten steuern die Tabellen so, dass pro Listenzeile exakt ein Datensatz entsteht.

## 0.8.0

Neuer Dateityp „Feste Satzlänge“ mit Konfiguration für Spalte, Startposition, Breite, Ausrichtung und Füllzeichen.

## 0.7.0

Neue Ausgabeformate für Excel, JSON und XML.

