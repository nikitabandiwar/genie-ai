import { describe, expect, it } from "vitest";
import { cleanForSpeech, pickVoice, speechSegments } from "./voice";

describe("bilingual speech", () => {
  it("strips markdown, emoji and reads rupees as words", () => {
    expect(cleanForSpeech("**Paneer Tikka** – ₹249 🔥 [menu](https://x.y)")).toBe("Paneer Tikka – 249 rupees menu");
  });

  it("splits Hindi and English into separate runs", () => {
    expect(speechSegments("आपके लिए Paneer Tikka है, ₹249 में")).toEqual([
      { lang: "hi-IN", text: "आपके लिए" },
      { lang: "en-IN", text: "Paneer Tikka" },
      { lang: "hi-IN", text: "है, 249 रुपये में" },
    ]);
  });

  it("keeps plain English and Hinglish in one English run", () => {
    expect(speechSegments("Haan, biryani mil gayi!")).toEqual([{ lang: "en-IN", text: "Haan, biryani mil gayi!" }]);
  });

  it("picks an exact voice, then any voice in the same language", () => {
    const voices = [
      { lang: "en-US", name: "us" },
      { lang: "hi_IN", name: "hi" },
    ];
    expect(pickVoice(voices, "hi-IN")?.name).toBe("hi");
    expect(pickVoice(voices, "en-IN")?.name).toBe("us");
    expect(pickVoice([{ lang: "fr-FR" }], "hi-IN")).toBeUndefined();
  });
});

describe("reading aloud in short pieces", () => {
  it("splits on sentence ends, including the Hindi danda", async () => {
    const { sentenceChunks } = await import("./voice");
    expect(sentenceChunks("पाव भाजी तैयार है। Want it? Yes.")).toEqual(["पाव भाजी तैयार है।", "Want it?", "Yes."]);
    expect(sentenceChunks("a ".repeat(200), 50).every((c) => c.length <= 50)).toBe(true);
  });
});
