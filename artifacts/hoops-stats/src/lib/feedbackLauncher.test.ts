import { expect, test } from "vitest";
import { getFeedbackState, hostFeedbackButton, requestFeedback, subscribeFeedback } from "./feedbackLauncher";

test("the floating button stays hidden while any page button is on screen", () => {
  const first = hostFeedbackButton();
  const second = hostFeedbackButton();
  first();
  first(); // cleaning up twice must not count twice
  expect(getFeedbackState().hosts).toBe(1);
  second();
  expect(getFeedbackState().hosts).toBe(0);
});

test("a press on a page button reaches the form", () => {
  let calls = 0;
  const stop = subscribeFeedback(() => { calls += 1; });
  const before = getFeedbackState().requests;
  requestFeedback();
  expect(getFeedbackState().requests).toBe(before + 1);
  expect(calls).toBe(1);
  stop();
  requestFeedback();
  expect(calls).toBe(1);
});
