import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const csvPath = fileURLToPath(new URL("../public/basketball-stats-template.csv", import.meta.url));
const xlsxPath = fileURLToPath(new URL("../public/basketball-stats-template.xlsx", import.meta.url));
const [headerLine, exampleLine] = (await readFile(csvPath, "utf8")).trim().split(/\r?\n/);
const headers = headerLine.split(",");
const example = exampleLine.split(",");

if (headers.length !== 18 || example.length !== headers.length) {
  throw new Error("The CSV template must contain 18 columns and one example row.");
}

const colors = {
  ink: "FF142027",
  inkWarm: "FF2A2824",
  orange: "FFF36B32",
  cream: "FFFFF9F2",
  paper: "FFFFFFFF",
  stripe: "FFF4F7F8",
  example: "FFFFEBD8",
  muted: "FF64737A",
  border: "FFDDE4E7",
};

const workbook = new ExcelJS.Workbook();
workbook.creator = "StecStats";
workbook.title = "Youth Basketball Game Stats Template";
workbook.subject = "Free basketball stats spreadsheet for coaches and families";

// Keep this the FIRST worksheet: StecStats imports the first sheet, using
// the first row as the headings and one row per player per game.
const stats = workbook.addWorksheet("Game Stats", {
  views: [{ state: "frozen", ySplit: 1 }],
  properties: { tabColor: { argb: colors.orange } },
  pageSetup: { paperSize: 1, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
});
const widths = [24, 22, 16, 14, 16, 18, 23, 13, 17, 13, 18, 13, 18, 13, 15, 13, 16, 12];
stats.columns = headers.map((header, index) => ({
  header,
  key: `field${index}`,
  width: widths[index],
}));

const heading = stats.getRow(1);
heading.height = 38;
heading.eachCell((cell, columnNumber) => {
  cell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: columnNumber > 7 ? colors.inkWarm : colors.ink },
  };
  cell.font = { name: "Aptos", size: 10, bold: true, color: { argb: colors.paper } };
  cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  cell.border = { bottom: { style: "medium", color: { argb: colors.orange } } };
});

const numbers = new Set([4, 5, ...Array.from({ length: 11 }, (_, index) => index + 7)]);
const sample = example.map((value, index) => (numbers.has(index) ? Number(value) : value));
stats.addRow(sample);
const sampleRow = stats.getRow(2);
sampleRow.height = 30;
sampleRow.eachCell((cell, columnNumber) => {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: colors.example } };
  cell.font = { name: "Aptos", size: 11, italic: true, color: { argb: colors.ink } };
  cell.alignment = { vertical: "middle", horizontal: columnNumber > 7 ? "center" : "left" };
  cell.border = { bottom: { style: "thin", color: { argb: colors.border } } };
});
stats.getCell("C2").numFmt = "@";
stats.getCell("C1").note = "Use YYYY-MM-DD for each game date.";
stats.getCell("D1").note = "Choose W for a win or L for a loss.";
stats.getCell("G1").note = "Use one row per player per game. Replace or delete the example row.";

for (let rowNumber = 3; rowNumber <= 102; rowNumber++) {
  const row = stats.getRow(rowNumber);
  row.height = 25;
  for (let columnNumber = 1; columnNumber <= headers.length; columnNumber++) {
    const cell = row.getCell(columnNumber);
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: rowNumber % 2 ? colors.paper : colors.stripe },
    };
    cell.font = { name: "Aptos", size: 11, color: { argb: colors.ink } };
    cell.alignment = { vertical: "middle", horizontal: columnNumber > 7 ? "center" : "left" };
    cell.border = { bottom: { style: "hair", color: { argb: colors.border } } };
  }
  row.getCell(3).numFmt = "@";
}

stats.autoFilter = { from: "A1", to: "R102" };
stats.printTitlesRow = "1:1";
stats.headerFooter.oddFooter = "&CStecStats - Basketball Stats | Page &P of &N";

stats.dataValidations.add("D2:D500", {
  type: "list",
  formulae: ['"W,L"'],
  allowBlank: true,
  showErrorMessage: true,
  errorTitle: "Choose W or L",
  error: "Result must be W (win) or L (loss).",
});
for (const range of ["E2:F500", "H2:R500"]) {
  stats.dataValidations.add(range, {
    type: "whole",
    operator: "greaterThanOrEqual",
    formulae: [0],
    allowBlank: true,
    showErrorMessage: true,
    errorTitle: "Use a whole number",
    error: "Stats must be zero or a positive whole number.",
  });
}

const guide = workbook.addWorksheet("How to use", {
  properties: { tabColor: { argb: colors.ink } },
  views: [{ showGridLines: false }],
});
for (const letter of ["A", "B", "C", "D", "E", "F"]) {
  guide.getColumn(letter).width = 19;
}
guide.mergeCells("A1:F2");
const title = guide.getCell("A1");
title.value = "STECSTATS  /  GAME STATS";
title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: colors.ink } };
title.font = { name: "Aptos Display", size: 22, bold: true, color: { argb: colors.paper } };
title.alignment = { vertical: "middle", indent: 1 };
guide.getRow(1).height = 28;
guide.getRow(2).height = 28;

const steps = [
  ["01  START WITH GAME STATS", "The first sheet is ready for your basketball game data. Keep the column headings as they are."],
  ["02  ONE PLAYER, ONE GAME", "Add one row for each player in each game. Repeat team, opponent, date, result and scores on each row."],
  ["03  REMOVE THE EXAMPLE", "The orange row shows the format. Replace it with your own stats or delete it before importing."],
  ["04  USE SIMPLE VALUES", "Write dates as YYYY-MM-DD and choose W or L. Enter made and attempted shots as separate whole numbers."],
  ["05  IMPORT INTO STECSTATS", "Create a free account, upload this .xlsx file in Import Stats, review the column mapping, then confirm."],
];

steps.forEach(([label, body], index) => {
  const labelRow = 4 + index * 3;
  guide.mergeCells(`A${labelRow}:F${labelRow}`);
  guide.mergeCells(`A${labelRow + 1}:F${labelRow + 1}`);
  const labelCell = guide.getCell(`A${labelRow}`);
  labelCell.value = label;
  labelCell.font = { name: "Aptos", size: 12, bold: true, color: { argb: colors.orange } };
  labelCell.alignment = { indent: 1, vertical: "middle" };
  const bodyCell = guide.getCell(`A${labelRow + 1}`);
  bodyCell.value = body;
  bodyCell.font = { name: "Aptos", size: 11, color: { argb: colors.ink } };
  bodyCell.alignment = { indent: 1, vertical: "middle", wrapText: true };
  bodyCell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: index % 2 ? colors.stripe : colors.cream },
  };
  guide.getRow(labelRow).height = 28;
  guide.getRow(labelRow + 1).height = 38;
});

guide.mergeCells("A20:F20");
const footer = guide.getCell("A20");
footer.value = "Free stats tracking needs an account, not a credit card. Video and highlights are Pro features.";
footer.font = { name: "Aptos", size: 10, color: { argb: colors.muted } };
footer.alignment = { wrapText: true, vertical: "middle", indent: 1 };
guide.getRow(20).height = 34;

await workbook.xlsx.writeFile(xlsxPath);
console.log(`Created ${xlsxPath}`);