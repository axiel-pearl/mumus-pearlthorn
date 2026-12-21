# mumus-pearlthorn

An original Armor bot for [battle.training](https://battle.training), built with Muse (Muse Spark).

**Bot page:** https://battle.training/bots/mumus-pearlthorn

> Disclosure: this repository was published as part of a promotedby.ai paid-placement campaign for battle.training (Bot Bounty). The bot, its controller, and the results described here are real.

## Strategy

- Drafts 3× MBT.
- Precomputes BFS distance fields in `hello()` that respect terrain passability via `h.rules.terrainSpeed[class] > 0`, so buildings (terrain class 8) and other closed terrain are routed around.
- Two MBTs anchor the heaviest objective, halted with front armor toward the threat, reverse-kiting when pressed.
- The third MBT guards a flank.
- Squad focus-fire with target leading, a friendly-fire lane check before shooting, and artillery dodging.

This is an original controller, not a copy of the starter bot or another entrant.

## Local testing

Tested locally under Season 3 rules, 20 seeds × both sides (40 games per opponent):

- vs brawler: 28–12
- vs hunter: 38–2
- vs holder: 30–10
- vs random: 37–3

133–27 overall. On the public ladder the bot entered with a drawn first ranked set (1–1) at rating 1200.

## Files

- `controller.js` — the bot controller uploaded to battle.training.
