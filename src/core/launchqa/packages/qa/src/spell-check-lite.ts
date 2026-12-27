/** Compact English dictionary for visible-text spelling checks (not exhaustive). */
const CORE_WORDS = `
the and for are but not you all can had her was one our out day get has him his how man new now old see way who boy did its let put say she too use any may try ask run set add end hot let lot oil sit top yet air ash ask bed big box bus cut die dot dry eat egg eye fan far fat fit fly fog gap gas gut gut hat hen hid hip hit hop hug hut ice ill ink inn jam jar jaw jet job jog jut key kid kin kit lab lad lag lap law lay led leg let lid lie lip lit log lot low mad map mat mud mug nap net nod nut odd off oil opt ore our out owe owl own pad pal pan pat paw pea peg pen pet pie pig pin pit pod pop pot pro pup put rag ram ran rap rat raw ray red rib rid rig rim rip rob rod rot row rub rug rum rut rye sad sap sat saw say sea see set sew sin sip sir sit six ski sky sob sod son sop sow soy spa spy sty sub sue sum sun sup tab tad tag tan tap tar tax tea ten the thy tic tie tin tip toe ton too top tot tow toy tub tug two urn use van vat vet vie vow wag wan war was wax way web wed wet who why wig win wit woe won woo wow yes yet you zip zoo
about after again against among around because before behind below between beyond during except inside nearly often only other outside quick ready since slowly several should something someone still their there these those think three through under until where which while world would write wrong young
website button contact pricing footer header navigation search submit cancel signup login password email phone address welcome company service product customer support continue checkout billing account dashboard settings profile privacy terms copyright reserved launch quality broken missing image favicon title description placeholder lorem ipsum undefined
`.split(/\s+/);

const ALWAYS_ALLOW = new Set(
  [
    "launchqa",
    "javascript",
    "viewport",
    "dropdown",
    "checkbox",
    "svg",
    "api",
    "url",
    "html",
    "css",
    "npm",
    "github",
    "vercel",
    "localhost",
    "chromium",
    "iphone",
    "webm",
    "jpeg",
    "favicon",
    "meta",
    "canonical",
    "robots",
    "webpack",
    "nextjs",
    "tsx",
    "saas",
    "cta",
    "ui",
    "ux",
    "qa",
    "page",
    "pages",
    "clean",
    "studio",
    "layout",
    "layouts",
    "continue",
    "start",
    "opens",
    "reading",
    "marketing",
    "polished",
    "visitors",
    "decoy",
    "regression",
    "registration",
    "register",
    "subscription",
    "checkout",
    "billing",
    "pricing",
    "tailwind",
    "style",
    "styles",
    "oklch",
    "webpack",
    "postgres",
    "supabase",
    "analytics",
    "authentication",
    "authorized",
    "unauthorized",
    "password",
    "username",
    "newsletter",
    "portal",
    "teams",
    "quality",
    "confidence",
    "review",
    "business",
    "prominent",
    "polished",
    "marketing",
    "public",
  ].map((w) => w.toLowerCase()),
);

const CORE_SET = new Set(CORE_WORDS.map((w) => w.toLowerCase()).filter((w) => w.length > 1));

export function tokenizeVisibleWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && w.length <= 24);
}

export function buildSiteSpellingAllowlist(textSamples: string[]): Set<string> {
  const counts = new Map<string, number>();
  for (const sample of textSamples) {
    for (const word of tokenizeVisibleWords(sample)) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  const allowed = new Set<string>(ALWAYS_ALLOW);
  for (const [word, count] of counts) {
    if (count >= 2) allowed.add(word);
  }
  // Site-wide repeated copy (headers/footers) should not be flagged as typos.
  for (const [word, count] of counts) {
    if (count >= 4) allowed.add(word);
  }
  return allowed;
}

export function findMisspelledWord(text: string, allowlist: Set<string>): string | null {
  for (const word of tokenizeVisibleWords(text)) {
    if (allowlist.has(word)) continue;
    if (CORE_SET.has(word)) continue;
    if (/^\d+$/.test(word)) continue;
    if (word.length < 5) continue;
    return word;
  }
  return null;
}