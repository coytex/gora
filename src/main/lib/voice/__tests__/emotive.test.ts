import { describe, expect, it } from "vitest"
import { emotiveGender, normalizeEmotion, parseSaySegments, splitSentences, stripSayTags } from "../emotive"
import { splitVoiceReply, stripSayTagsForDisplay } from "../../../../shared/device-context"

describe("emotive helpers", () => {
  it("parses <say emotion> segments, defaults untagged to neutral", () => {
    const segs = parseSaySegments('Привет. <say emotion="happy">Рад тебя слышать!</say> Как дела?')
    expect(segs).toEqual([
      { text: "Привет.", emotion: "neutral" },
      { text: "Рад тебя слышать!", emotion: "happy" },
      { text: "Как дела?", emotion: "neutral" },
    ])
  })

  it("maps unknown emotions to neutral and is case-insensitive", () => {
    expect(normalizeEmotion("WARM")).toBe("warm")
    expect(normalizeEmotion("ecstatic")).toBe("neutral")
    expect(parseSaySegments('<say emotion="bogus">Текст</say>')[0]!.emotion).toBe("neutral")
  })

  it("strips tags for display but plain text is unchanged", () => {
    expect(stripSayTags('<say emotion="sad">Мне жаль.</say>')).toBe("Мне жаль.")
    expect(stripSayTags("Обычный текст")).toBe("Обычный текст")
  })

  it("derives gender from the voice id", () => {
    expect(emotiveGender("emotive-male")).toBe("male")
    expect(emotiveGender("emotive-female")).toBe("female")
    expect(emotiveGender(null)).toBe("female")
  })

  it("splits sentences keeping punctuation", () => {
    expect(splitSentences("Раз. Два! Три?")).toEqual(["Раз.", "Два!", "Три?"])
  })

  it("splitVoiceReply keeps say tags in speak but removes them from display", () => {
    const short = splitVoiceReply('<say emotion="warm">Готово, напомню в семь.</say>')
    expect(short.speak).toContain("<say")
    expect(short.display).toBe("Готово, напомню в семь.")
    // no tags → display stays null (unchanged behaviour)
    expect(splitVoiceReply("Готово, напомню в семь.").display).toBeNull()
  })

  it("stripSayTagsForDisplay removes only the tags", () => {
    expect(stripSayTagsForDisplay('A <say emotion="happy">B</say> C')).toBe("A B C")
  })
})
