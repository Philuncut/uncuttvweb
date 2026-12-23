import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  newsletterAnbieter,
  newsletterQuelle,
  requestNewsletterSignup,
} from "@/lib/newsletter";

/**
 * Die Weiche zwischen Ghost und dem eigenen Newsletter-Dienst. Ohne
 * NEWSLETTER_ANBIETER=uncuttv bleibt alles bei Ghost. fetch ist ersetzt: es
 * geht keine Anfrage hinaus.
 */

type Aufruf = { url: string; init: RequestInit };

const ENV = ["NEWSLETTER_ANBIETER", "NEWSLETTER_API_URL", "NEWSLETTER_WEBSITE_KEY", "GHOST_API_URL"];
const vorher: Record<string, string | undefined> = {};
const echtesFetch = globalThis.fetch;
const echtesLog = console.error;
let aufrufe: Aufruf[] = [];

function antworten(fn: (url: string) => Response): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    aufrufe.push({ url, init: init ?? {} });
    return fn(url);
  }) as typeof fetch;
}

function kopf(a: Aufruf, name: string): string | undefined {
  return (a.init.headers as Record<string, string>)[name];
}

beforeEach(() => {
  for (const k of ENV) {
    vorher[k] = process.env[k];
    delete process.env[k];
  }
  aufrufe = [];
  console.error = () => {};
});

afterEach(() => {
  for (const k of ENV) {
    if (vorher[k] === undefined) delete process.env[k];
    else process.env[k] = vorher[k];
  }
  globalThis.fetch = echtesFetch;
  console.error = echtesLog;
});

describe("newsletterAnbieter", () => {
  it("ist Ghost, solange nicht genau uncuttv eingestellt ist", () => {
    assert.equal(newsletterAnbieter(), "ghost");
    process.env.NEWSLETTER_ANBIETER = "irgendwas";
    assert.equal(newsletterAnbieter(), "ghost");
    process.env.NEWSLETTER_ANBIETER = " UncutTV ";
    assert.equal(newsletterAnbieter(), "uncuttv");
  });
});

describe("newsletterQuelle", () => {
  it("nimmt nur bekannte Kennungen", () => {
    assert.equal(newsletterQuelle("shop-kasse"), "shop-kasse");
    assert.equal(newsletterQuelle("fremd"), "shop-footer");
    assert.equal(newsletterQuelle(undefined), "shop-footer");
    assert.equal(newsletterQuelle(["shop-kasse"]), "shop-footer");
  });
});

describe("requestNewsletterSignup", () => {
  it("geht ohne Schalter zu Ghost und nie zum Dienst", async () => {
    process.env.GHOST_API_URL = "https://ghost.example.test/";
    process.env.NEWSLETTER_WEBSITE_KEY = "geheim";
    antworten((url) =>
      url.endsWith("/integrity-token/") ? new Response("tok") : new Response("{}", { status: 201 })
    );
    assert.equal(await requestNewsletterSignup(" Anna@Example.com ", "203.0.113.7", { quelle: "shop-kasse" }), "sent");
    assert.deepEqual(
      aufrufe.map((a) => a.url),
      [
        "https://ghost.example.test/members/api/integrity-token/",
        "https://ghost.example.test/members/api/send-magic-link/",
      ]
    );
    const body = JSON.parse(String(aufrufe[1].init.body));
    assert.equal(body.email, "anna@example.com");
    assert.deepEqual(body.labels, ["shop-subscriber"]);
    assert.equal(kopf(aufrufe[1], "X-Newsletter-Website-Key"), undefined);
  });

  it("geht bei uncuttv an den Dienst, mit Schlüssel, Besucher-IP, Sprache und Quelle", async () => {
    process.env.NEWSLETTER_ANBIETER = "uncuttv";
    process.env.NEWSLETTER_API_URL = "https://news.example.test/";
    process.env.NEWSLETTER_WEBSITE_KEY = "geheim";
    process.env.GHOST_API_URL = "https://ghost.example.test";
    antworten(() => Response.json({ ok: true, titel: "t", text: "x" }));
    assert.equal(
      await requestNewsletterSignup(" Anna@Example.com ", "203.0.113.7", { sprache: "en", quelle: "shop-kasse" }),
      "sent"
    );
    assert.equal(aufrufe.length, 1);
    assert.equal(aufrufe[0].url, "https://news.example.test/newsletter/anmelden");
    assert.equal(aufrufe[0].init.method, "POST");
    assert.equal(kopf(aufrufe[0], "Content-Type"), "application/json");
    assert.equal(kopf(aufrufe[0], "X-Newsletter-Website-Key"), "geheim");
    assert.equal(kopf(aufrufe[0], "X-Newsletter-Besucher-IP"), "203.0.113.7");
    assert.deepEqual(JSON.parse(String(aufrufe[0].init.body)), {
      email: "anna@example.com",
      sprache: "en",
      quelle: "shop-kasse",
      website: "",
    });
  });

  it("nimmt Standardadresse, Deutsch und shop-footer, und lässt die IP weg, wenn keine bekannt ist", async () => {
    process.env.NEWSLETTER_ANBIETER = "uncuttv";
    process.env.NEWSLETTER_WEBSITE_KEY = "geheim";
    antworten(() => Response.json({ ok: true }));
    assert.equal(await requestNewsletterSignup("anna@example.com", null), "sent");
    assert.equal(aufrufe[0].url, "https://news.uncuttv.at/newsletter/anmelden");
    assert.equal(kopf(aufrufe[0], "X-Newsletter-Besucher-IP"), undefined);
    const body = JSON.parse(String(aufrufe[0].init.body));
    assert.equal(body.sprache, "de");
    assert.equal(body.quelle, "shop-footer");
  });

  it("bildet 400, 429 und 503 des Dienstes ab", async () => {
    process.env.NEWSLETTER_ANBIETER = "uncuttv";
    process.env.NEWSLETTER_WEBSITE_KEY = "geheim";
    for (const [status, erwartet] of [
      [400, "invalid"],
      [429, "rate_limited"],
      [503, "unavailable"],
      [500, "unavailable"],
    ] as const) {
      antworten(() => Response.json({ ok: false }, { status }));
      assert.equal(await requestNewsletterSignup("anna@example.com", null), erwartet);
    }
    globalThis.fetch = (async () => {
      throw new Error("Netz weg");
    }) as typeof fetch;
    assert.equal(await requestNewsletterSignup("anna@example.com", null), "unavailable");
  });

  it("ruft ohne Schlüssel niemanden und prüft die Adresse vor jedem Abruf", async () => {
    process.env.NEWSLETTER_ANBIETER = "uncuttv";
    antworten(() => Response.json({ ok: true }));
    assert.equal(await requestNewsletterSignup("anna@example.com", null), "not_configured");
    process.env.NEWSLETTER_WEBSITE_KEY = "geheim";
    assert.equal(await requestNewsletterSignup("keine adresse", null), "invalid");
    assert.equal(aufrufe.length, 0);
  });
});
