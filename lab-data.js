// Board Game Sandbox — the Game lab's registry data.
//
// Baked from game-registry.md, the registry's document home — keep the
// two in step when an entry changes. Read-only: the lab page renders
// this and nothing else; there is no editing UI and no API behind it.

export const DESIGNS = [
  {
    name: 'Robot Factory (working title)',
    stage: 'drafted',
    pitch: 'Worker placement and worker enhancement in a fictional robot factory: your fleet of robots builds more robots. Simultaneous action programming — pair each robot with a Room Assignment card, line them up at your door, and resolution fills the rooms deterministically. No choices after submission.',
    parts: {
      Objective: 'Victory points. A special KPI room lets robots set end-game scoring tasks (e.g. a number of robots built, total fleet speed); a few immediate points come off the conveyor belts, and certain upgrades may score for being assigned to certain rooms.',
      Contents: 'Robots assembled from three parts — legs (speed), a torso (strength) and a head (special abilities, e.g. VP boosts). Parts come off the belts and sit in inventory. Room Assignment cards, one per robot per round. Three belts: A (3 slots, moves 1) carries heads only; B (4 slots, moves 2) carries a bit of everything including Salvage; C (5 slots, moves 3) carries legs and torsos only. Rooms: conveyor room, Construction Room, Upgrade Room, KPI room. A door per player where robots queue.',
      Setup: '2–4 players (test with 3), 8 rounds. Starting fleet: three robots each — Speedy (3 speed, 1 strength), Bulky (1 speed, 3 strength) and Steady (2 and 2), all with Basic heads.',
      Flow: 'Each round, all players simultaneously pair every robot with a Room Assignment card, order their line at the door, and declare any build, upgrade or KPI choices up front. Resolution is then fully deterministic: robots fill spots in line order, then speed, then strength; belts fill from the start; a stronger robot may share a spot with a weaker one. Belt robots take the item in their slot; Construction assembles legs + torso + head into a new robot; Upgrade swaps one part for one from inventory; KPI room sets an end-game scoring task. Belts then advance by their speed and refill at the start.',
    },
    brief: 'games/robot-factory/brief.md — draft v0.1 (wireframes: games/robot-factory/wireframes.html).',
    playtest: 'None yet.',
  },
];

export const REFERENCE_GAMES = [
  {
    name: 'Tic-tac-toe',
    stage: 'playtested',
    pitch: "The sandbox's first game — the bottom rung of the build ladder.",
    parts: {
      Objective: 'Three of your pieces in a row on the grid.',
      Contents: 'One 3×3 grid; two supplies of 5 pieces (Crosses, Noughts); seats X and O.',
      Setup: 'Empty grid; players claim seats; the GM passes play to the first player.',
      Flow: 'Place one piece from your supply into an empty cell and submit; the GM approves and passes play.',
    },
    brief: 'No bundled brief — written when a GM table is created. Setup: setups/tic-tac-toe.json.',
    playtest: 'playtest-reviews-2026-12-14.md — two simulated first-timers, full game; 10-item fix list.',
  },
  {
    name: 'Splendor',
    stage: 'built — in live play',
    pitch: 'Gem-trading engine builder: take gems, buy cards, attract nobles.',
    parts: {
      Objective: 'First to 15 prestige (round finishes; most prestige wins, fewest cards breaks a tie).',
      Contents: '90 development cards in three tier decks + 10 noble tiles; gem token pieces in six colours (gold wild); per-player gem pool supplies, bought-cards and reserved zones; prestige counters.',
      Setup: 'Bank 4 per colour + 5 gold; tier decks shuffled, 4 cards face up per tier; 3 nobles face up.',
      Flow: "Take 3 different gems, buy a face-up or reserved card, or reserve a card and take gold; at Tyler's tables a take that breaks the 10-token limit returns the excess in the same turn. The GM rules each submitted turn and refills slots.",
    },
    brief: 'The brief field of setups/splendor.json.',
    playtest: 'No formal report — exercised through live games.',
  },
  {
    name: 'Yahtzee',
    stage: 'playtested',
    pitch: 'Five-dice category game, built on the generic dice and scorecard components.',
    parts: {
      Objective: 'Highest total once all 13 categories are filled, one per turn.',
      Contents: 'Five d6; a dice cup that dumps rolls into a tray; one shared held-dice zone; one scorecard (13 categories + Upper Bonus + Total).',
      Setup: 'Five dice in the cup; empty scorecard, one column per seat.',
      Flow: 'Up to three rolls per turn (cup roll dumps to the tray; keepers move to the held zone; reroll from the tray), then fill one empty category cell and submit. The GM verifies the score against the dice and returns all dice to the cup.',
    },
    brief: 'The brief field of setups/yahtzee.json.',
    playtest: 'yahtzee-playtest-2026-12-15.md — two full rounds with scripted beats; playable end to end (Alex 65, Sam 36).',
  },
  {
    name: 'Ninety-nine (3 players)',
    stage: 'built',
    pitch: "David Parlett's exact-bid trick game — your bid is three cards, in code (♣3 ♥2 ♠1 ♦0).",
    parts: {
      Objective: 'Score by making your exact bid; game to 100, a rubber is three games.',
      Contents: '36-card pack (A K Q J 10 9 8 7 6 per suit); per player a private hand, a private bid zone and a tricks counter; trump and lead readout tiles; score counters.',
      Setup: 'Pack shuffled; 12 cards each; hands and bid zones private to their owners; trump set from the previous deal (first deal: no trump).',
      Flow: 'Simultaneous bidding phase (3 bid cards face down; premium bids per the brief), then trick play following suit, winner leads next. At deal end the GM reveals the bids in place, scores, and deals the next deal in the same ruling.',
    },
    brief: 'The brief field of setups/ninety-nine.json (rules source: pagat.com).',
    playtest: 'None yet — the dummy game carries the playtest history.',
  },
  {
    name: 'Railroad Ink',
    stage: 'playtesting',
    pitch: 'Roll-and-write route building: every player draws the same four rolled routes onto their own 7×7 board to connect its exits into networks.',
    parts: {
      Objective: 'Highest total after 7 rounds — Networks + Longest Highway + Longest Railway + Central spaces − Errors (ties: fewest Errors, then a draw).',
      Contents: 'Four custom dice (3 route dice + 1 station die, faces printed twice) in a shared GM-rolled tray; per player a printed board (background art with the exits outside the perimeter) with 49 bare cell zones, six Special Route tiles (the standard edition\u2019s six), a hand zone; a Round counter; one GM-filled scorecard.',
      Setup: 'Boards in a 2×2 grid on one canvas; dice standing in the tray; Round counter at 1; specials unspent.',
      Flow: 'Each round the GM rolls the tray, declares every claimed player awaited and spawns the four rolled tiles into each hand; players place simultaneously on their own boards (rotate/flip toolbar) and submit; the GM rules each board independently, scores all boards after round 7 and sets the winner marker.',
    },
    brief: 'The brief field of setups/railroad-ink.json (= games/railroad-ink/brief.md; specials verified against Tyler\u2019s physical board, brief D7).',
    playtest: 'Launched for playtesting 17 Dec 2026 — Tyler playtests first.',
  },
  {
    name: 'Ninety-nine (2 players + dummy)',
    stage: 'in live playtest',
    pitch: 'The 2-player form: a third, face-down hand whose cards the live players play in turn.',
    parts: {
      Objective: 'As the 3-player game — exact bids score; the dummy scores like a player.',
      Contents: 'Same 36-card pack; two private hands plus the dummy hand (hidden until bids are in); three private bid zones; tricks and score counters for all three hands; trump and lead readout tiles.',
      Setup: "12 cards each; the dummy's first 3 cards are dealt into its bid; scores and trump carry across the deals of a match.",
      Flow: 'Both live players bid simultaneously; the GM then flips the dummy hand face up. The non-dealer leads; whoever plays for the dummy plays its card. Deal end: bids revealed in place, scored, next deal dealt in the same ruling.',
    },
    brief: 'The brief field of setups/ninety-nine-dummy.json (rules source: pagat.com).',
    playtest: 'ninetynine-playtest-2026-12-15.md — bidding round verified; a full live match (Tyler vs Matt) running since 16 Dec.',
  },
];
