Kategori: Prop desk / trader tool
Tagline: Pass the test. Trade the treasury.
Plattform: Raydium LaunchLab (egen plattforms-config)
CA: (vid launch)   Domän: –   X: –
Stil: labkit · board · eget tema "desk" (trading-grön) · eget typsnitt-set (Archivo smal / Hanken Grotesk / JetBrains Mono)

## Vad som är riktigt / larp
Riktigt (live):
- Inloggning med wallet-signatur (bara ett meddelande, aldrig en transaktion)
- Holder-koll av $FUNDED live via RPC (på när TOKEN_CA är satt)
- 7-dagars paper-challenge: 10 SOL, +20 % = klarad, −10 % (fast golv, 9 SOL) = underkänd, max 2 SOL per coin, min $10K likviditet, minsta köp 0,05 SOL, 1 % swap-avgift
- Fills på live DexScreener-priser med slippage från poolens likviditet. Servern hämtar priset själv.
- Regelmotorn körs vid varje trade, varje gång desken laddas och minst en gång per dygn (Vercel cron)
- Topplista, verdicts (klarade/underkända), en profil per trader (#t=WALLET)
- Treasury: oclaimade plattformsavgifter i LaunchLabs fee vault + treasury-walletens saldo, läst från kedjan
Larp (märkt Preview på sajten):
- Funded wallets, utbetalningar och 80/20-delningen

## Fyll i vid launch
- index.html, CONFIG överst: ca, x, buy, platformId
- Vercel → Settings → Environment Variables:
  - TOKEN_CA = $FUNDED:s CA (slår på holder-kollen)
  - PLATFORM_ADMIN = plattformens admin-wallet (eller PLATFORM_ID direkt), TREASURY = wallet som avgifterna claimas till (valfri)
  - HELIUS_API_KEY eller RPC_URL (valfritt, annars publik RPC)
- Lagring: en privat Vercel Blob-store kopplad till projektet (BLOB_READ_WRITE_TOKEN). Utan den visar desken Preview.

## Kolla efter deploy
- Lampan (Live när coins laddar), coins laddar, typsnitten syns, og-bilden visas på X
- /api/desk svarar med storage: true
- Logga in, starta en challenge, köp och sälj en coin

## Filer
- index.html, docs.html: sajten (byggd med labkit)
- api/: desk, me, auth, start, trade (+ _lib.js med reglerna), proxy
- grafik/: pfp, banner, launch, og, fav
