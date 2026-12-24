/**
 * Muster-Widerrufsformular als PDF, ohne Fremdbibliothek erzeugt: eine A4-Seite,
 * Standardschrift Helvetica, Text aus `MUSTER_FORMULAR`. Dieselben Bytes liefert die
 * Route /muster-widerrufsformular.pdf und hängt die Bestellbestätigung an.
 */
import { MUSTER_FORMULAR } from "./widerruf-text";

const BREITE = 595.28;
const HOEHE = 841.89;
const RAND = 62;
const TEXTBREITE = BREITE - 2 * RAND;

/** Zeichenbreiten von Helvetica in Tausendstel der Schriftgröße (Standard-Metrik). */
const SCHMAL = new Set("ijl.,:;!|'()[]/ ftI".split(""));
function breite(text: string, groesse: number, fett: boolean): number {
  let summe = 0;
  for (const z of text) {
    if (SCHMAL.has(z)) summe += 300;
    else if (z === "m" || z === "w" || z === "M" || z === "W") summe += 850;
    else if (z >= "A" && z <= "Z") summe += 690;
    else summe += 560;
  }
  return (summe / 1000) * groesse * (fett ? 1.06 : 1);
}

function umbrechen(text: string, groesse: number, fett: boolean, max: number): string[] {
  const zeilen: string[] = [];
  let zeile = "";
  for (const wort of text.split(/\s+/)) {
    const versuch = zeile ? `${zeile} ${wort}` : wort;
    if (zeile && breite(versuch, groesse, fett) > max) {
      zeilen.push(zeile);
      zeile = wort;
    } else {
      zeile = versuch;
    }
  }
  if (zeile) zeilen.push(zeile);
  return zeilen;
}

/** Text als PDF-Zeichenkette in WinAnsi (Umlaute und ß liegen dort wie in Latin-1). */
function pdfText(text: string): string {
  let aus = "";
  for (const z of text) {
    const code = z.charCodeAt(0);
    if (z === "(" || z === ")" || z === "\\") aus += `\\${z}`;
    else if (code === 0x2013) aus += "\\226";
    else if (code === 0x2014) aus += "\\227";
    else if (code === 0x00a0) aus += " ";
    else if (code < 256) aus += z;
    else aus += "?";
  }
  return aus;
}

export function baueWiderrufsformularPdf(): Buffer {
  const befehle: string[] = [];
  let y = HOEHE - 80;

  const absatz = (text: string, groesse: number, fett = false, abstand = 10) => {
    for (const zeile of umbrechen(text, groesse, fett, TEXTBREITE)) {
      befehle.push(
        `BT /${fett ? "F2" : "F1"} ${groesse} Tf ${RAND} ${y.toFixed(2)} Td (${pdfText(zeile)}) Tj ET`
      );
      y -= groesse * 1.45;
    }
    y -= abstand;
  };
  const linie = () => {
    befehle.push(`0.6 w ${RAND} ${y.toFixed(2)} m ${(BREITE - RAND).toFixed(2)} ${y.toFixed(2)} l S`);
  };

  absatz(MUSTER_FORMULAR.titel, 18, true, 8);
  absatz(MUSTER_FORMULAR.einleitung, 11, false, 14);
  absatz(MUSTER_FORMULAR.an, 11, false, 14);
  absatz(MUSTER_FORMULAR.erklaerung, 11, false, 26);
  linie();
  y -= 26;
  linie();
  y -= 30;
  for (const feld of MUSTER_FORMULAR.felder) {
    absatz(feld, 11, false, 22);
    linie();
    y -= 30;
  }
  absatz(MUSTER_FORMULAR.fussnote, 10, false, 0);

  const inhalt = Buffer.from(befehle.join("\n"), "latin1");
  const objekte: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R /Lang (de-AT) >>", "latin1"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${BREITE} ${HOEHE}] ` +
        "/Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
      "latin1"
    ),
    Buffer.from(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
      "latin1"
    ),
    Buffer.from(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
      "latin1"
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${inhalt.length} >>\nstream\n`, "latin1"),
      inhalt,
      Buffer.from("\nendstream", "latin1"),
    ]),
    Buffer.from(`<< /Title (${pdfText(MUSTER_FORMULAR.titel)}) /Producer (UncutTV) >>`, "latin1"),
  ];

  const teile: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const versatz: number[] = [];
  let laenge = teile[0].length;
  objekte.forEach((obj, i) => {
    versatz.push(laenge);
    const teil = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      obj,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    teile.push(teil);
    laenge += teil.length;
  });

  const anzahl = objekte.length + 1;
  let xref = `xref\n0 ${anzahl}\n0000000000 65535 f \n`;
  for (const v of versatz) xref += `${String(v).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${anzahl} /Root 1 0 R /Info ${objekte.length} 0 R >>\nstartxref\n${laenge}\n%%EOF\n`;
  teile.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(teile);
}
