import { buildSeasonWorkbook } from "@workspace/season-export";

export async function downloadSeason(rows: (string | number)[][], fileName: string) {
  const workbook = await buildSeasonWorkbook(rows);
  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Safari still needs the address for a moment after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
