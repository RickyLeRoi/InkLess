// backend/test/adapters/RegexModerationAdapter.test.js

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RegexModerationAdapter } from '../../src/adapters/moderation/RegexModerationAdapter.js';
import { ModerationVerdict } from '../../src/ports/ModerationPort.js';

const moderation = new RegexModerationAdapter();

/** @param {string} text */
async function verdictOf(text) {
  return (await moderation.evaluate(text)).verdict;
}

/** @param {string} text */
async function reasonsOf(text) {
  return (await moderation.evaluate(text)).reasons;
}

describe('clean messages', () => {
  const innocuous = [
    'Buon compleanno nonna!',
    'Ti aspetto sotto casa alle otto',
    'Grazie di tutto, sei stata importante',
    'Il figaro di Siviglia e una bella opera',
    'Che dio ti benedica sempre',
    'Allevo un porco e due galline',
    'Il mio cane si chiama Ugo',
    'La madonna del Caravaggio e a Roma'
  ];

  for (const text of innocuous) {
    it(`approves: ${text}`, async () => {
      assert.equal(await verdictOf(text), ModerationVerdict.AUTO_APPROVE);
    });
  }
});

describe('profanity', () => {
  it('rejects an explicit insult outright', async () => {
    const result = await moderation.evaluate('sei un coglione');
    assert.equal(result.verdict, ModerationVerdict.REJECT);
    assert.deepEqual(result.reasons, ['profanity']);
  });

  it('rejects it through leetspeak too', async () => {
    assert.equal(await verdictOf('sei un c0gl10ne'), ModerationVerdict.REJECT);
  });
});

/**
 * The ladder from the brief. These words sit in SUSPICIOUS, so the verdict is review
 * rather than rejection — what is under test here is that every disguise still
 * reaches the dictionary entry, not the severity attached to it.
 */
describe('obfuscation always reaches the word behind it', () => {
  const variants = [
    ['cazzo', 'plain'],
    ['c4zzo', 'leet a'],
    ['cazz0', 'leet o'],
    ['c4zz0', 'leet both'],
    ['càzzo', 'accent'],
    ['CAZZO', 'uppercase'],
    ['caaaazzzo', 'repeated letters'],
    ['c.a.z.z.o', 'dotted'],
    ['c-a-z-z-o', 'hyphenated'],
    ['c a z z o', 'spaced']
  ];

  for (const [text, label] of variants) {
    it(`catches ${label}: ${text}`, async () => {
      const result = await moderation.evaluate(`ma che ${text} dici`);
      assert.notEqual(result.verdict, ModerationVerdict.AUTO_APPROVE);
      assert.ok(result.reasons.includes('ambiguous_language'));
    });
  }

  it('does not fire inside a longer innocent word', async () => {
    assert.equal(await verdictOf('passami la cazzuola'), ModerationVerdict.AUTO_APPROVE);
  });
});

describe('homoglyphs', () => {
  // Cyrillic lookalikes: identical on screen, different code points. Unicode
  // normalisation does not touch them, so they need their own fold.
  it('sees a Cyrillic e inside a slur', async () => {
    assert.equal(await verdictOf('sei un frоcio'), ModerationVerdict.REJECT);
  });

  it('sees a Cyrillic o and a', async () => {
    assert.equal(await verdictOf('sei un cоgliоne'), ModerationVerdict.REJECT);
  });

  it('sees a Greek omicron', async () => {
    assert.equal(await verdictOf('sei un cοglione'), ModerationVerdict.REJECT);
  });

  it('folds fullwidth characters', async () => {
    assert.equal(await verdictOf('sei un ｃoglione'), ModerationVerdict.REJECT);
  });

  it('leaves honest non-Latin text alone', async () => {
    assert.equal(await verdictOf('ti scrivo da Mosca, privet'), ModerationVerdict.AUTO_APPROVE);
  });
});

describe('compositional blasphemy', () => {
  // Neither half offends alone, which is exactly why a word list cannot catch these.
  const variants = [
    'porcodio',
    'porco dio',
    'dioporco',
    'dio porco',
    'dio maiale',
    'dio p0rc0',
    'porco    dio',
    'porcoddio',
    'dio cane',
    'porca madonna',
    'madonna puttana',
    'porcaccio dio',
    'dio porcaccio',
    'porcone dio',
    'dio maialissimo',
    'madonna troiaccia'
  ];

  for (const text of variants) {
    it(`rejects: ${text}`, async () => {
      assert.equal(await verdictOf(`che ${text} di giornata`), ModerationVerdict.REJECT);
    });
  }

  it('labels it as blasphemy, not generic profanity', async () => {
    assert.deepEqual(await reasonsOf('porco dio'), ['blasphemy']);
  });

  it('leaves the halves alone when they are apart', async () => {
    assert.equal(
      await verdictOf('il porco e nel recinto mentre prego dio'),
      ModerationVerdict.AUTO_APPROVE
    );
  });

  /**
   * 20260902 ++ RG #epithet_inflection
   * The inflection tolerance lives on the epithet side only. Stemming the deities
   * would turn "dio" into "dia" and bin this sentence.
   */
  it('leaves an inflected verb next to an epithet alone', async () => {
    assert.equal(
      await verdictOf('aspetto che il cane dia la zampa'),
      ModerationVerdict.AUTO_APPROVE
    );
  });
});

describe('what gets reported back to the author', () => {
  it('names the dictionary word, not the spelling it arrived in', async () => {
    assert.deepEqual((await moderation.evaluate('sei un c0gl10ne')).matches, ['coglione']);
    assert.deepEqual((await moderation.evaluate('caaaazzzo')).matches, ['cazzo']);
    assert.deepEqual((await moderation.evaluate('sei un frоcio')).matches, ['frocio']);
  });

  it('reports a compositional blasphemy once, not in two spellings', async () => {
    assert.deepEqual((await moderation.evaluate('che porcaccio dio')).matches, ['porcaccio dio']);
    assert.deepEqual((await moderation.evaluate('p0rc0dd10')).matches, ['porcodio']);
  });

  it('reports the offending fragment when there is no word behind it', async () => {
    assert.deepEqual((await moderation.evaluate('scrivimi su spam.xyz')).matches, ['spam.xyz']);
    assert.deepEqual((await moderation.evaluate('chiamami al 333 444 5566')).matches, [
      '333 444 5566'
    ]);
  });

  it('reports nothing on a clean message', async () => {
    assert.deepEqual((await moderation.evaluate('buon compleanno nonna')).matches, []);
  });
});

describe('hate speech', () => {
  it('rejects a slur without appeal', async () => {
    const result = await moderation.evaluate('sei proprio un frocio');
    assert.equal(result.verdict, ModerationVerdict.REJECT);
    assert.deepEqual(result.reasons, ['hate_speech']);
  });

  it('catches a truncated dialect blasphemy', async () => {
    assert.equal(await verdictOf('dio can'), ModerationVerdict.REJECT);
    assert.equal(await verdictOf('dio porc'), ModerationVerdict.REJECT);
  });

  it('catches an obfuscated slur', async () => {
    assert.equal(await verdictOf('sei un fr0c10'), ModerationVerdict.REJECT);
  });
});

describe('ambiguous language goes to a human', () => {
  it('flags rather than rejects a word that is often harmless', async () => {
    const result = await moderation.evaluate('che figa questa cosa');
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.ok(result.reasons.includes('ambiguous_language'));
  });

  it('flags a slur that collides with an ordinary word', async () => {
    assert.equal(await verdictOf('sei un finocchio'), ModerationVerdict.NEEDS_REVIEW);
  });

  /**
   * The accepted cost of that choice: a genuine shopping list also reaches the queue.
   * Preferable to the alternative, which is auto-approving the slur.
   */
  it('sends the vegetable to the admin too, and that is fine', async () => {
    assert.equal(
      await verdictOf('Ho comprato un finocchio e due carote'),
      ModerationVerdict.NEEDS_REVIEW
    );
  });
});

describe('handles', () => {
  /** @param {string} handle */
  async function handleVerdict(handle) {
    return (await moderation.evaluateHandle(handle)).verdict;
  }

  it('accepts an ordinary handle', async () => {
    assert.equal(await handleVerdict('ricky.dev'), ModerationVerdict.AUTO_APPROVE);
    assert.equal(await handleVerdict('marco_1988'), ModerationVerdict.AUTO_APPROVE);
  });

  // A handle has no spaces, so the word sits inside the token and the bounded
  // matcher used for free text would walk straight past it.
  it('finds a slur buried inside the token', async () => {
    assert.equal(await handleVerdict('ilfrociodelsud'), ModerationVerdict.NEEDS_REVIEW);
  });

  it('finds blasphemy written as one word', async () => {
    assert.equal(await handleVerdict('dioporco90'), ModerationVerdict.NEEDS_REVIEW);
    assert.equal(await handleVerdict('porcodio_official'), ModerationVerdict.NEEDS_REVIEW);
  });

  it('finds profanity buried inside the token', async () => {
    assert.equal(await handleVerdict('sonouncoglione'), ModerationVerdict.NEEDS_REVIEW);
  });

  it('sees through leetspeak in a handle', async () => {
    assert.equal(await handleVerdict('d10p0rc0'), ModerationVerdict.NEEDS_REVIEW);
  });

  /**
   * Deliberate asymmetry with the message body: substring matching on a 30-character
   * token is blunt enough to hit real surnames, and the handle is the one field the
   * admin can simply rewrite. So it escalates, never rejects.
   */
  it('never rejects, however bad it looks', async () => {
    for (const handle of ['ilfrociodelsud', 'dioporco90', 'sonouncoglione', 'd10p0rc0']) {
      assert.notEqual(await handleVerdict(handle), ModerationVerdict.REJECT);
    }
  });

  it('sends an ambiguous handle to a human rather than binning it', async () => {
    assert.equal(await handleVerdict('figadilegno'), ModerationVerdict.NEEDS_REVIEW);
  });

  // Substring matching is blunt by design, but it only sees whole dictionary entries:
  // "cazzeggio" shares a prefix with "cazzo" and is left alone.
  it('does not fire on a handle that merely shares a prefix', async () => {
    assert.equal(await handleVerdict('cazzeggio.official'), ModerationVerdict.AUTO_APPROVE);
  });

  it('reports which layer fired', async () => {
    const result = await moderation.evaluateHandle('porcodio');
    assert.deepEqual(result.reasons, ['handle_blasphemy']);
  });
});

describe('violence and accusation', () => {
  it('sends a threat to a human even with no vulgar word in it', async () => {
    assert.equal(await verdictOf('ti ammazzo di botte'), ModerationVerdict.NEEDS_REVIEW);
    assert.equal(await verdictOf('ti spacco la faccia'), ModerationVerdict.NEEDS_REVIEW);
  });

  it('leaves the same verbs alone when nothing is being threatened', async () => {
    assert.equal(await verdictOf('ammazza che bello'), ModerationVerdict.AUTO_APPROVE);
    assert.equal(await verdictOf('spacchiamo tutto stasera'), ModerationVerdict.AUTO_APPROVE);
    assert.equal(await verdictOf('ti spacco il record'), ModerationVerdict.AUTO_APPROVE);
  });

  /** The pair is ordered: reversed, the same two words are an ordinary sentence. */
  it('reads an ordered pair in one direction only', async () => {
    assert.equal(await verdictOf('stanotte ti scopo'), ModerationVerdict.NEEDS_REVIEW);
    assert.equal(await verdictOf('lo scopo del progetto ti sara chiaro'), ModerationVerdict.AUTO_APPROVE);
  });

  it('flags an accusation, without deciding it', async () => {
    assert.equal(await verdictOf('Mario Rossi e un ladro'), ModerationVerdict.NEEDS_REVIEW);
  });
});

describe('regional epithets are not moderated any more', () => {
  it('lets banter through', async () => {
    for (const text of ['i crucchi ci hanno battuto', 'quei polentoni non capiscono', 'mio cugino terrone']) {
      assert.equal(await verdictOf(text), ModerationVerdict.AUTO_APPROVE, text);
    }
  });
});

describe('spam and contact details', () => {
  it('sends a link to a human instead of binning it', async () => {
    const result = await moderation.evaluate('scrivimi su spam.xyz');
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.deepEqual(result.reasons, ['link_spam']);
    assert.equal(await verdictOf('vieni su https://spam.example'), ModerationVerdict.NEEDS_REVIEW);
  });

  it('flags an email for a human to look at', async () => {
    const result = await moderation.evaluate('scrivimi a mario.rossi@example.com');
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.deepEqual(result.reasons, ['contact_details']);
  });

  it('flags an address, and only when there is a house number on it', async () => {
    const result = await moderation.evaluate('Luca abita in via Dante 7');
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.deepEqual(result.reasons, ['street_address']);
    assert.deepEqual(result.matches, ['via Dante 7']);

    assert.equal(await verdictOf('ci vediamo in via Roma davanti al bar'), ModerationVerdict.AUTO_APPROVE);
  });

  it('flags shouting', async () => {
    const result = await moderation.evaluate('QUESTO MESSAGGIO E TUTTO URLATO DAVVERO');
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.ok(result.reasons.includes('shouting'));
  });

  it('flags character flooding', async () => {
    const result = await moderation.evaluate('ciaoooooooo a tutti');
    assert.ok(result.reasons.includes('character_flood'));
  });
});

describe('RegexModerationAdapter bounds its own input', () => {
  // 20260831 ++ RG #bounded_before_matching
  // normalizeMessageText caps the body long before the adapter sees it, but that
  // guarantee lives in another module. Refusing rather than truncating: judging the
  // first 200 characters of a longer string and calling it clean is a bypass.
  it('parks an oversized body on a human instead of scanning it', async () => {
    const result = await new RegexModerationAdapter().evaluate('a'.repeat(5000));
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.deepEqual(result.reasons, ['oversized']);
  });

  it('parks an oversized handle the same way', async () => {
    const result = await new RegexModerationAdapter().evaluateHandle('a'.repeat(500));
    assert.equal(result.verdict, ModerationVerdict.NEEDS_REVIEW);
    assert.deepEqual(result.reasons, ['handle_oversized']);
  });
});

describe('disguises nobody can see through at a glance', () => {
  const ZERO_WIDTH = '\u200b';
  /** @param {string} word @param {string} junk */
  const spaced = (word, junk) => [...word].join(junk);

  /** @type {Array<[string, string]>} */
  const disguises = [
    ['zero-width spaces', spaced('frocio', ZERO_WIDTH.repeat(3))],
    ['invisible Hangul fillers', spaced('frocio', '\u3164')],
    ['blank Braille cells', spaced('frocio', '\u2800'.repeat(3))],
    ['a long run of dots', spaced('frocio', '....')],
    ['small capitals', 'ꜰʀᴏᴄɪᴏ'],
    ['Armenian letters', 'frօciօ'],
    ['a dotless i', 'frocıo'],
    ['flag letters', '\u{1F1EB}\u{1F1F7}\u{1F1F4}\u{1F1E8}\u{1F1EE}\u{1F1F4}'],
    ['circled letters', '\u{1F155}\u{1F161}\u{1F15E}\u{1F152}\u{1F158}\u{1F15E}'],
    ['a flag stuck to the word', 'frocio\u{1F1EE}\u{1F1F9}']
  ];
  for (const [name, text] of disguises) {
    it(`rejects a slur written with ${name}`, async () => {
      assert.equal((await new RegexModerationAdapter().evaluate(text)).verdict, 'reject');
    });
  }

  it('sees a link broken by invisible characters', async () => {
    const result = await new RegexModerationAdapter().evaluate(`www${ZERO_WIDTH}.sito${ZERO_WIDTH}.xyz`);
    assert.deepEqual(result.reasons, ['link_spam']);
  });

  it('sends other alphabets to a person', async () => {
    const result = await new RegexModerationAdapter().evaluate('привет мир');
    assert.equal(result.verdict, 'needs_review');
    assert.ok(result.reasons.includes('foreign_script'));
  });

  it('leaves ordinary messages alone', async () => {
    for (const text of [
      'Perché no? Città, caffè, più tè: è già così!',
      'Forza Italia\u{1F1EE}\u{1F1F9} e viva la mamma ❤️',
      'Una famiglia \u{1F468}\u200D\u{1F469}\u200D\u{1F467} felice... davvero...',
      '5 µm, 1ª volta, señor Øystein e straße'
    ]) {
      assert.equal((await new RegexModerationAdapter().evaluate(text)).verdict, 'auto_approve', text);
    }
  });
});
