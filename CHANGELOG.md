# Changelog

## 1.0.0 (2026-12-24)


### Features

* **agent:** ask before cancelling an order, and hand over to the backup without retrying ([28dede8](https://github.com/harryjeesan/twiggy-genie/commit/28dede84751e073d6f8c19b33985e3f07071bea5))
* **genie:** keep chat state on the server, add a backup model and usage limits ([67a4038](https://github.com/harryjeesan/twiggy-genie/commit/67a4038222d818ae23504d3d26325738b1f6f4df))
* list and revoke your tokens on the Connect page ([321139c](https://github.com/harryjeesan/twiggy-genie/commit/321139cfc442a4e15504ec57891c87382fd2132d))
* **mcp:** add remove_from_cart and clear_cart tools ([c9ff9ce](https://github.com/harryjeesan/twiggy-genie/commit/c9ff9ce5eb84599198485fa83b5a7ed78046b18f))
* **mcp:** decline the server-to-client SSE stream with 405 ([b4313bc](https://github.com/harryjeesan/twiggy-genie/commit/b4313bcf4d8d9d22bdf3916126c13238f398096b))
* **profile:** add address and delivery area that drive the ETA ([ebe8d52](https://github.com/harryjeesan/twiggy-genie/commit/ebe8d529937571a718a726f31028d3c164528155))
* reset a forgotten password with an emailed code ([56e8975](https://github.com/harryjeesan/twiggy-genie/commit/56e897557ecc41ad16f5d27449655496279fa079))
* **server:** log each request and add security and no-store headers ([b813089](https://github.com/harryjeesan/twiggy-genie/commit/b8130893d650dddfaccf5e3a6efc772958cdc30a))
* show your name on your food profile ([50bbf12](https://github.com/harryjeesan/twiggy-genie/commit/50bbf122ce58f99edf9e4ba6a9aa5219091a62e7))
* Twiggy Commerce API, MCP server and Genie web app ([c3f5544](https://github.com/harryjeesan/twiggy-genie/commit/c3f554474447ff4dd95fa37686f65a36921d3ac5))
* twiggy Genie v0.1, MCP food ordering with Genie web app ([892ac0e](https://github.com/harryjeesan/twiggy-genie/commit/892ac0edcf574474df0df22f7a52ddb8dd6e16c2))
* warn that cancelling while the food is being prepared may be charged ([de50831](https://github.com/harryjeesan/twiggy-genie/commit/de5083189df3febb493d080b6888468a4d804d57))
* **web:** cancel an order with a button and a countdown ([c5d2593](https://github.com/harryjeesan/twiggy-genie/commit/c5d2593468984bf846fa4c09697563a59c87a9d7))
* **web:** edit the cart from the cart panel ([270c014](https://github.com/harryjeesan/twiggy-genie/commit/270c01420e2c0c36d68ddbb41a249da4b2d239f0))
* **web:** food photo slideshow behind frosted-glass panels ([c07edb2](https://github.com/harryjeesan/twiggy-genie/commit/c07edb24c55c0c60a26d0b3422bfef26de16dddd))
* **web:** mic stops by itself when you pause, like browser dictation ([672cd90](https://github.com/harryjeesan/twiggy-genie/commit/672cd90fb29ed6b5a4a70509024220075817f69e))
* **web:** new chat layout with a welcome screen and floating header ([50c8206](https://github.com/harryjeesan/twiggy-genie/commit/50c8206f529ac6f2d1ec072831b24eaf3056ac5a))
* **web:** say in the chat when the Cancel button cancels an order ([977218e](https://github.com/harryjeesan/twiggy-genie/commit/977218e409b859a11cef4a3b5bd7d95edc1e21ea))
* **web:** SEO metadata, robots, sitemap, share image and security headers ([b823d39](https://github.com/harryjeesan/twiggy-genie/commit/b823d39f628ff288d7461235d4d24f3193617b99))
* **web:** show the cancel window as a bar that empties until out for delivery ([18e148c](https://github.com/harryjeesan/twiggy-genie/commit/18e148cd716653a1d436febaffefde6e6fc87e77))
* **web:** speak to Genie with a mic button (browser speech-to-text) ([e677857](https://github.com/harryjeesan/twiggy-genie/commit/e677857069a7546382715274702c22e278585207))


### Bug Fixes

* **agent:** don't loop on "confirm?" when the model re-previews the same order ([4feaf8f](https://github.com/harryjeesan/twiggy-genie/commit/4feaf8f162a332161a77f8dab205af0f6482f955))
* **agent:** hand over to the backup model when overloaded mid-answer, reply in English by default ([223fe45](https://github.com/harryjeesan/twiggy-genie/commit/223fe4518f511ba0a67ea93732ef3bba74643f26))
* **agent:** recover from a model that goes silent mid-turn ([f787018](https://github.com/harryjeesan/twiggy-genie/commit/f787018af502abe52d234775696861c63fc42210))
* **api:** cancel an order at most once ([97f6264](https://github.com/harryjeesan/twiggy-genie/commit/97f6264f0aab01b477bc9988e454f026295052b7))
* **db:** spell Neon's sslmode=require as verify-full to silence the pg warning ([3dfaebd](https://github.com/harryjeesan/twiggy-genie/commit/3dfaebd3f2dba51b44bd66f271483fee0eea86f7))
* **deps:** upgrade drizzle-orm, zod and vitest past known advisories ([b61da24](https://github.com/harryjeesan/twiggy-genie/commit/b61da24ce3aa524d9929da90ad6d9de665ff9325))
* resolve CodeQL findings in input parsing and error responses ([3b6d21d](https://github.com/harryjeesan/twiggy-genie/commit/3b6d21df6d4dd524ba78a500fb3b08b0d1d6b55e))
* **web:** keep the chat inside its window and drop stale order previews ([ba8db27](https://github.com/harryjeesan/twiggy-genie/commit/ba8db272206b1b77a4e36a2297b59bc7d1c41af9))
* **web:** make the mic work in every browser by transcribing on the server ([047e0fb](https://github.com/harryjeesan/twiggy-genie/commit/047e0fbf7a0c16ee82d70b777e96cf3ccb4a5d3d))
* **web:** show real minutes to delivery in the order tracker ([92b72f6](https://github.com/harryjeesan/twiggy-genie/commit/92b72f64796ff7cf023112bb2fe95b819e8fd486))
* **web:** turn the mic off while Genie is answering ([ec3d475](https://github.com/harryjeesan/twiggy-genie/commit/ec3d4756b3390b3b73689e2826c13af205056bd0))


### Documentation

* add ARCHITECTURE.md and eval results to the README ([50e4830](https://github.com/harryjeesan/twiggy-genie/commit/50e483086b3e357b5b92d88f03233c28b567c0bd))
* add live links and how to connect to the top of the README ([7ce7928](https://github.com/harryjeesan/twiggy-genie/commit/7ce7928f3632bf3d820c37f988bdb8f200fc043b))
* describe the cancel confirmation, single cancel and the declined MCP stream ([86afb02](https://github.com/harryjeesan/twiggy-genie/commit/86afb020a173d80dbb5340cf56931c30ccbca2fa))
* describe Vercel hosting, stored chat state and Genie limits ([657f410](https://github.com/harryjeesan/twiggy-genie/commit/657f410419c737a8330cf01ce866d649a2cfceb1))
* production links, test login, feature status and AI usage log ([3fc5ffe](https://github.com/harryjeesan/twiggy-genie/commit/3fc5ffe7ed2a6395915cbc7d279480dd58db3719))
* production links, test login, feature status and AI usage log ([5039583](https://github.com/harryjeesan/twiggy-genie/commit/50395833f383637971f0f6c5fd4550e9d8d91a7b))
* run the demo clock at SIM_SPEED 5 so orders stay cancellable for a few minutes ([4477db7](https://github.com/harryjeesan/twiggy-genie/commit/4477db7c61a99a76cdd097edaaee652d5218d0ec))
