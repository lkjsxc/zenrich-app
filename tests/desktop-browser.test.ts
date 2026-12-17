import { describe, expect, it } from "vitest";
import { isUniversityAddress } from "../src/core/desktop-browser";

describe("desktop university browser route", () => {
  it("allows only the confirmed secure university and identity hosts", () => {
    for (const url of [
      "https://www.nnn.ed.nico/home",
      "https://nnn.ed.nico/courses/1",
      "https://portal.zen.ac.jp/",
      "https://account.nicovideo.jp/login",
      "https://zen.ac.jp/mypage_login",
      "https://auth.zenid.jp/u/login/identifier",
      "https://zenid.jp/home",
    ])
      expect(isUniversityAddress(url), url).toBe(true);
    for (const url of [
      "http://www.nnn.ed.nico/",
      "https://www.nnn.ed.nico.evil.test/",
      "https://evil.nnn.ed.nico/",
      "https://evil@portal.zen.ac.jp/",
      "https://portal.zen.ac.jp:8443/",
      "https://127.0.0.1/",
      "http://tauri.localhost/",
      "tauri://localhost/",
      "javascript:alert(1)",
      "https://api.nnn.ed.nico/",
    ])
      expect(isUniversityAddress(url), url).toBe(false);
  });
});
