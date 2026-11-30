import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { DatabaseService } from "../../src/database/database.service";
import { FlashcardType } from "../../src/flashcard/domain/flashcard-type.enum";
import { createTestApp, TEST_USER_ID } from "../helpers/test-app.helper";
import { TestDatabaseUtils } from "../helpers/test-database.helper";

/**
 * MDRS-248. A deck's cards come back in the order they were added, also after
 * one of them is edited. An Emsile deck is read in the book's order; the list
 * had no ORDER BY, so an edited card moved to wherever Postgres wrote its new
 * row version, and the cards of one bulk INSERT shared one `created_at`.
 */
describe("Flashcard order (e2e)", () => {
  let app: INestApplication;
  let dbUtils: TestDatabaseUtils;
  let deckId: string;

  const card = (n: number) => ({
    type: FlashcardType.VOCABULARY,
    contentFront: `front ${n}`,
    contentBack: `back ${n}`,
  });

  const fronts = async (): Promise<string[]> => {
    const response = await request(app.getHttpServer()).get(
      `/flashcard/cards?deckId=${deckId}`
    );
    expect(response.status).toBe(200);
    return response.body.map(
      (row: { contentFront: string }) => row.contentFront
    );
  };

  beforeAll(async () => {
    app = await createTestApp({ authUserId: TEST_USER_ID });
    dbUtils = new TestDatabaseUtils(app.get<DatabaseService>(DatabaseService));
  });

  beforeEach(async () => {
    await dbUtils.cleanTables("flashcards", "decks");
    const deck = await request(app.getHttpServer())
      .post("/flashcard/decks")
      .send({ title: "Emsile-i Muhtelife" });
    expect(deck.status).toBe(201);
    deckId = deck.body.id;
  });

  afterAll(async () => {
    await dbUtils.cleanTables("flashcards", "decks");
    await app.close();
  });

  it("lists the cards of one bulk call in the order they were sent", async () => {
    const sent = Array.from({ length: 24 }, (_, n) => card(n));
    const created = await request(app.getHttpServer())
      .post(`/flashcard/decks/${deckId}/cards/bulk`)
      .send(sent);
    expect(created.status).toBe(201);

    expect(await fronts()).toEqual(sent.map((c) => c.contentFront));
  });

  it("keeps an edited card in its place", async () => {
    for (const n of [0, 1, 2, 3, 4]) {
      const created = await request(app.getHttpServer())
        .post(`/flashcard/decks/${deckId}/cards`)
        .send([card(n)]);
      expect(created.status).toBe(201);
    }
    const before = await request(app.getHttpServer()).get(
      `/flashcard/cards?deckId=${deckId}`
    );
    const first = before.body[0] as { id: string };

    for (const round of [1, 2, 3]) {
      const edited = await request(app.getHttpServer())
        .patch(`/flashcard/cards/${first.id}`)
        .send({ contentBack: `back 0, edit ${round}` });
      expect(edited.status).toBe(200);
    }

    expect(await fronts()).toEqual([
      "front 0",
      "front 1",
      "front 2",
      "front 3",
      "front 4",
    ]);
  });
});
