/**
 * Opt-in integration check: consumes the REAL uploaded/merged bytes produced
 * by hoops-stats' browser reliability suite. Does not access game/customer DB
 * rows or upload objects. Uses the actual production reel renderer and concat.
 */
import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  buildSegments, renderGameSegments, concatSegments, HIGHLIGHT_FIELDS, LOWLIGHT_FIELDS,
} from "../highlightGenerator";
import { marker, packets } from "./recordingMedia";

const enabled = process.env.RECORDING_REEL_CHECK === "1";
const output = path.resolve(import.meta.dirname, "../../../../../generated-artifacts/recording");

describe.skipIf(!enabled)("uploaded synthetic recording → production reels", () => {
  it("preserves packet duration and the tagged visual clock in highlights AND lowlights", async () => {
    // Missing/stale evidence is a failure on an explicit run, never a fake pass.
    const report = JSON.parse(await fs.readFile(path.join(output, "capture-report.json"), "utf8"));
    expect(report.hardwareValidation).toBe("PENDING");
    const master = path.join(output, "master.mp4");
    expect(createHash("sha256").update(await fs.readFile(master)).digest("hex")).toBe(report.masterSha256);
    const source = packets(master);
    expect(Math.abs(source.duration - report.represented)).toBeLessThan(1.25);
    const results = [];
    for (const [kind, fields] of [["highlight", HIGHLIGHT_FIELDS], ["lowlight", LOWLIGHT_FIELDS]] as const) {
      const events = report.events.filter((e: { statField: string; delta: number }) => e.delta > 0 && fields.has(e.statField));
      expect(events.length).toBeGreaterThan(0);
      const names = new Map([[1, "Marker Player"]]);
      const plan = buildSegments(events, source.duration, names);
      const rendered = await renderGameSegments(
        master, output, kind, events, names, 0, undefined, undefined, source.duration * 1000,
        undefined, undefined, undefined, path.resolve(import.meta.dirname, "../../../assets/watermark.png"),
      );
      expect(rendered.segPaths).toHaveLength(plan.length);
      const reel = path.join(output, `${kind}.mp4`);
      await concatSegments(rendered.segPaths, output, reel, rendered.hasAudio);
      const packetReport = packets(reel);
      expect(packetReport.maxGap).toBeLessThan(0.15);
      const clipDurations = rendered.segPaths.map(file => packets(file).duration);
      expect(Math.abs(packetReport.duration - clipDurations.reduce((sum, d) => sum + d, 0))).toBeLessThan(0.6);
      const markers = [];
      let offset = 0;
      for (let i = 0; i < plan.length; i++) {
        for (const moment of plan[i].moments) {
          const time = offset + moment.timeSec - plan[i].start - 0.2;
          const decoded = marker(reel, Math.max(0, time));
          // Identify the event using its represented source timestamp.
          const index = report.events.findIndex((event: { videoTimestampMs: number }) =>
            Math.abs(event.videoTimestampMs / 1000 - moment.timeSec) < 2);
          expect(index).toBeGreaterThanOrEqual(0);
          const expected = report.expectedMarkers[index];
          expect(Math.abs(decoded - expected)).toBeLessThan(1.25);
          markers.push({ reelTime: time, decoded, expected });
        }
        offset += clipDurations[i];
      }
      results.push({ kind, packets: packetReport, markers });
    }
    await fs.writeFile(path.join(output, "reel-report.json"), JSON.stringify({
      syntheticOnly: true, hardwareValidation: "PENDING", results,
    }, null, 2));
  }, 180_000);
});
