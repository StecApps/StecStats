/** What a season file needs to know about a game. Both the website and the server's games fit this. */
export type SeasonStatLine = {
  playerId: number;
  playerName: string;
  points: number;
  ftMade: number;
  ftAttempted: number;
  twoMade: number;
  twoAttempted: number;
  threeMade: number;
  threeAttempted: number;
  assists: number;
  rebounds: number;
  steals: number;
  turnovers: number;
  blocks: number;
};
export type SeasonGame = {
  id: number;
  teamName: string;
  opponent: string;
  date: string;
  result: string;
  teamScore: number;
  opponentScore: number;
  stats?: SeasonStatLine[];
};

type Column = { header: string; width: number; value: (game: SeasonGame, line: SeasonStatLine) => string | number };

/**
 * Same headings as the free stat sheet, so a downloaded season can be brought
 * back in through Import Stats. Points is the one extra column.
 */
export const GAME_COLUMNS: Column[] = [
  { header: "Team Name", width: 24, value: (game) => game.teamName },
  { header: "Opponent", width: 22, value: (game) => game.opponent },
  { header: "Date", width: 13, value: (game) => game.date.slice(0, 10) },
  { header: "Result", width: 9, value: (game) => game.result },
  { header: "Team Score", width: 12, value: (game) => game.teamScore },
  { header: "Opponent Score", width: 16, value: (game) => game.opponentScore },
  { header: "Player Name", width: 23, value: (_game, line) => line.playerName },
  { header: "Points", width: 9, value: (_game, line) => line.points },
  { header: "FT Made", width: 10, value: (_game, line) => line.ftMade },
  { header: "FT Attempted", width: 14, value: (_game, line) => line.ftAttempted },
  { header: "2PT Made", width: 11, value: (_game, line) => line.twoMade },
  { header: "2PT Attempted", width: 15, value: (_game, line) => line.twoAttempted },
  { header: "3PT Made", width: 11, value: (_game, line) => line.threeMade },
  { header: "3PT Attempted", width: 15, value: (_game, line) => line.threeAttempted },
  { header: "Assists", width: 9, value: (_game, line) => line.assists },
  { header: "Rebounds", width: 11, value: (_game, line) => line.rebounds },
  { header: "Steals", width: 9, value: (_game, line) => line.steals },
  { header: "Turnovers", width: 11, value: (_game, line) => line.turnovers },
  { header: "Blocks", width: 9, value: (_game, line) => line.blocks },
];

/** One row per player per game, oldest game first. */
export function seasonRows(games: SeasonGame[], playerId?: number): (string | number)[][] {
  return [...games]
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
    .flatMap((game) => (game.stats ?? [])
      .filter((line) => playerId === undefined || line.playerId === playerId)
      .map((line) => GAME_COLUMNS.map((column) => column.value(game, line))));
}

/** Without a year, the file covers every season. */
export function seasonFileName(year?: number | null, playerName?: string): string {
  const who = playerName?.replace(/[^\p{L}\p{N} '-]/gu, "").trim();
  const when = year == null ? "all seasons" : `${year}-${String(year + 1).slice(-2)}`;
  return `StecStats ${who ? `${who} ` : ""}${when}.xlsx`;
}

const columnLetter = (header: string) => String.fromCharCode(65 + GAME_COLUMNS.findIndex((column) => column.header === header));

/** Builds the workbook: every game on the first sheet, each player's totals on the second. */
export async function buildSeasonWorkbook(rows: (string | number)[][]) {
  // Excel support is large, so it loads only when someone asks for a file.
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "StecStats";

  const style = (sheet: import("exceljs").Worksheet) => {
    const heading = sheet.getRow(1);
    heading.height = 24;
    heading.eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2A2824" } };
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
    });
  };

  // Import Stats reads the first sheet, so the games stay first.
  const games = workbook.addWorksheet("Games", { views: [{ state: "frozen", ySplit: 1 }] });
  games.columns = GAME_COLUMNS.map(({ header, width }) => ({ header, width }));
  games.addRows(rows);
  games.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + GAME_COLUMNS.length)}1` };
  style(games);

  const index = (header: string) => GAME_COLUMNS.findIndex((column) => column.header === header);
  const nameAt = index("Player Name");
  const names = [...new Set(rows.map((row) => String(row[nameAt])))].sort((a, b) => a.localeCompare(b));
  const totals = workbook.addWorksheet("Season totals", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  const counted = ["Points", "Rebounds", "Assists", "Steals", "Blocks", "Turnovers"];
  const shooting: [string, string[], string[]][] = [
    ["FG %", ["2PT Made", "3PT Made"], ["2PT Attempted", "3PT Attempted"]],
    ["3PT %", ["3PT Made"], ["3PT Attempted"]],
    ["FT %", ["FT Made"], ["FT Attempted"]],
  ];
  totals.columns = [
    { header: "Player Name", width: 23 },
    { header: "Games", width: 9 },
    ...counted.map((header) => ({ header, width: 12 })),
    ...counted.map((header) => ({ header: `${header} / game`, width: 17 })),
    ...shooting.map(([header]) => ({ header, width: 9 })),
  ];
  const nameColumn = columnLetter("Player Name");
  names.forEach((name, position) => {
    const at = position + 2;
    const mine = rows.filter((row) => row[nameAt] === name);
    const sum = (header: string) => mine.reduce((total, row) => total + Number(row[index(header)]), 0);
    const sumFormula = (header: string) => {
      const column = columnLetter(header);
      return `SUMIFS(Games!$${column}:$${column},Games!$${nameColumn}:$${nameColumn},$A${at})`;
    };
    const row = totals.addRow([
      name,
      { formula: `COUNTIF(Games!$${nameColumn}:$${nameColumn},$A${at})`, result: mine.length },
      ...counted.map((header) => ({ formula: sumFormula(header), result: sum(header) })),
      ...counted.map((header, offset) => ({
        formula: `${String.fromCharCode(67 + offset)}${at}/$B${at}`,
        result: sum(header) / mine.length,
      })),
      ...shooting.map(([, made, tried]) => {
        const attempts = tried.reduce((total, header) => total + sum(header), 0);
        const triedFormula = tried.map(sumFormula).join("+");
        return {
          formula: `IF((${triedFormula})=0,"",(${made.map(sumFormula).join("+")})/(${triedFormula}))`,
          result: attempts ? made.reduce((total, header) => total + sum(header), 0) / attempts : "",
        };
      }),
    ]);
    counted.forEach((_, offset) => { row.getCell(3 + counted.length + offset).numFmt = "0.0"; });
    shooting.forEach((_, offset) => { row.getCell(3 + counted.length * 2 + offset).numFmt = "0%"; });
  });
  style(totals);
  return workbook;
}
