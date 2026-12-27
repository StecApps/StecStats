import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { buildSeasonWorkbook, GAME_COLUMNS, seasonFileName, seasonRows, type SeasonGame } from "./index";

const line = (playerId: number, playerName: string, over = {}) => ({
  playerId, playerName, ftMade: 1, ftAttempted: 2, twoMade: 3, twoAttempted: 6, threeMade: 1, threeAttempted: 4,
  points: 10, assists: 2, rebounds: 5, steals: 1, turnovers: 3, blocks: 0, ...over,
});
const game = (id: number, date: string, stats: unknown[]) =>
  ({ id, teamId: 1, teamName: "Westside", opponent: "Riverside", date, result: "W", teamScore: 40, opponentScore: 31, stats, events: [], createdAt: date }) as unknown as SeasonGame;
const games = [
  game(2, "2026-12-05T00:00:00.000Z", [line(1, "Jordan Lee", { points: 21 }), line(2, "=Sam, \"C\"", { threeMade: 0, threeAttempted: 0 })]),
  game(1, "2026-11-01", [line(1, "Jordan Lee")]),
  game(3, "2026-12-06", []),
];

const reopen = async (rows: (string | number)[][]) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await (await buildSeasonWorkbook(rows)).xlsx.writeBuffer());
  return workbook;
};

describe("season download", () => {
  it("uses the stat sheet's headings, so the file can be imported again", () => {
    const sheet = readFileSync(new URL("../../../artifacts/hoops-stats/public/basketball-stats-template.csv", import.meta.url), "utf8").split(/\r?\n/)[0].split(",");
    expect(GAME_COLUMNS.map((column) => column.header).filter((header) => header !== "Points")).toEqual(sheet);
  });

  it("lists one row per player per game, oldest first, for everyone or one player", () => {
    expect(seasonRows(games).map((row) => [row[2], row[6], row[7]])).toEqual([
      ["2026-11-01", "Jordan Lee", 10], ["2026-12-05", "Jordan Lee", 21], ["2026-12-05", "=Sam, \"C\"", 10],
    ]);
    expect(seasonRows(games, 2)).toHaveLength(1);
  });

  it("writes a file with the games first and correct totals second", async () => {
    const workbook = await reopen(seasonRows(games));
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Games", "Season totals"]);
    const first = workbook.worksheets[0];
    expect(first.rowCount).toBe(4);
    expect(first.getCell("G4").value).toBe("=Sam, \"C\"");
    const totals = workbook.worksheets[1];
    const jordan = totals.getRow(totals.getCell("A2").value === "Jordan Lee" ? 2 : 3);
    const result = (column: number) => (jordan.getCell(column).value as { result: number }).result;
    expect(result(2)).toBe(2);
    expect(result(3)).toBe(31);
    expect(result(9)).toBe(15.5);
    expect(result(15)).toBeCloseTo(8 / 20);
    expect(result(16)).toBeCloseTo(2 / 8);
    expect(result(17)).toBeCloseTo(2 / 4);
  });

  it("names the file by season and player", () => {
    expect(seasonFileName(2026)).toBe("StecStats 2026-27.xlsx");
    expect(seasonFileName(null)).toBe("StecStats all seasons.xlsx");
    expect(seasonFileName(2025, "Jordan Lee/")).toBe("StecStats Jordan Lee 2025-26.xlsx");
  });
});
