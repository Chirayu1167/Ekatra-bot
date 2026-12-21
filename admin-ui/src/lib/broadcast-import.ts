const PHONE_HEADERS = new Set([
  "phone",
  "phone number",
  "phone_number",
  "mobile",
  "mobile number",
  "mobile_number",
  "whatsapp",
  "whatsapp number",
]);

export function firstColumnPhones(rows: string[]): string[] {
  const phones = rows.map((row) => row.trim()).filter(Boolean);
  const header = phones[0]?.toLowerCase();
  if (header && PHONE_HEADERS.has(header)) phones.shift();
  return phones;
}

export function parseFirstColumnCsv(input: string): string[] {
  const csv = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index]!;
    if (quoted) {
      if (character === '"') {
        if (csv[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (closedQuote && character !== "," && character !== "\r" && character !== "\n") {
      if (!/\s/.test(character)) throw new Error("The CSV contains an invalid quoted value.");
      continue;
    }
    if (character === '"') {
      if (field.trim()) throw new Error("The CSV contains an invalid quoted value.");
      field = "";
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
      closedQuote = false;
    } else if (character === "\r" || character === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      closedQuote = false;
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
    } else if (!closedQuote) {
      field += character;
    }
  }

  if (quoted) throw new Error("The CSV contains an unclosed quoted value.");
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return firstColumnPhones(rows.map((values) => values[0] ?? ""));
}

export function parseManualPhoneNumbers(input: string): string[] {
  return input
    .split(/\r?\n/)
    .flatMap((line) => line.split(/[,;]/))
    .map((phone) => phone.trim())
    .filter(Boolean);
}
