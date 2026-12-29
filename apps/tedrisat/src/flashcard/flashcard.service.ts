import {
  type AuthenticatedUser,
  AuthzForbiddenError,
  AuthzService,
} from "@medaris/common";
import { Injectable } from "@nestjs/common";
import { CardIncludeEnum } from "./domain/card-include.enum";
import { FlashcardProgressStatus } from "./domain/flashcard-progress-status.enum";
import { scheduleReview } from "./domain/review-schedule";
import { CreateFlashcardDto } from "./dto/create-flashcard.dto";
import { CreateFlashcardProgressDto } from "./dto/create-flashcard-progress.dto";
import { CardNotFoundError } from "./errors/card-not-found.error";
import { FlashcardRepository } from "./flashcard.repository";
import {
  ICreateFlashcard,
  IFlashcard,
  IFlashcardProgress,
  IStudyCard,
  IUpdateFlashcard,
} from "./flashcard.repository.interface";

/** The most repeats and the most unstarted cards one study round holds. */
export const STUDY_DUE_LIMIT = 50;
export const STUDY_NEW_LIMIT = 10;

export interface StudyRound {
  /** Due cards first, then the cards never studied. */
  cards: IStudyCard[];
  dueCount: number;
  newCount: number;
}

const validIncludes = new Set<string>(Object.values(CardIncludeEnum));

function toIncludeSet(include?: string[]): Set<CardIncludeEnum> {
  if (!include) return new Set();
  return new Set(
    include.filter((v): v is CardIncludeEnum => validIncludes.has(v))
  );
}

@Injectable()
export class FlashcardService {
  constructor(
    private readonly cardRepo: FlashcardRepository,
    private readonly authz: AuthzService
  ) {}

  async findById(
    id: string,
    userId: string,
    include?: string[]
  ): Promise<IFlashcard | null> {
    return this.cardRepo.findById(id, userId, toIncludeSet(include));
  }

  async findByDeckId(
    deckId: string,
    userId: string | null,
    include?: string[]
  ): Promise<IFlashcard[]> {
    return this.cardRepo.findByDeckId(deckId, userId, toIncludeSet(include));
  }

  /**
   * The parent deck of a card, or `null` when the card does not exist. The
   * card routes are authorized through their deck — there is no per-card
   * ownership table — so every `cards/:id` handler resolves this first.
   */
  async findDeckId(cardId: string): Promise<string | null> {
    return this.cardRepo.findDeckId(cardId);
  }

  /**
   * The parent deck of a card the caller may see, for the card routes'
   * `@Authz` resolver. A card that does not exist and a card in somebody
   * else's private deck raise the same `CardNotFoundError`: answering 403 for
   * the second would tell the caller the card is there (MDRS-43 AC-4, "must
   * not distinguish private from absent"). `TedrisatRoleResolver` cannot do
   * this for the card routes — it only ever sees the deck id, so its 404
   * would name the deck.
   *
   * SYSTEM_ADMIN sees every card, as on every decorated route. The resolver
   * runs before `AuthzService.can`, so the bypass is repeated here.
   */
  async findVisibleDeckId(
    user: AuthenticatedUser,
    cardId: string
  ): Promise<string> {
    const [row] = await this.cardRepo.findVisibilityByIds([cardId], user.sub);
    if (!row) throw new CardNotFoundError(cardId);
    if (
      !this.authz.isSystemAdmin(user) &&
      row.authorId !== user.sub &&
      !row.isPublic &&
      !row.sharedWithViewer
    ) {
      throw new CardNotFoundError(cardId);
    }
    return row.deckId;
  }

  async createMany(
    deckId: string,
    authorId: string,
    cards: CreateFlashcardDto[]
  ): Promise<IFlashcard[]> {
    // Named one by one: the route's `ParseArrayPipe` does not strip what the
    // DTO does not declare, so a spread would let a body choose the row's `id`.
    const newCards: ICreateFlashcard[] = cards.map((card) => ({
      type: card.type,
      contentFront: card.contentFront,
      contentBack: card.contentBack,
      contentMeta: card.contentMeta,
      deckId,
      authorId,
    }));
    return this.cardRepo.createMany(newCards);
  }

  /**
   * Record the caller's progress against a list of cards.
   *
   * The one route in the flashcard module whose authorization cannot be a
   * `@Authz` decorator: the body names N cards in any number of decks, and
   * `@Authz` names one resource, so a decorator would check the first id and
   * wave the rest through. The check therefore lives here, and it is a batch:
   * one `findVisibilityByIds` for every distinct id, against the two queries
   * per card the controller's stopgap was paying.
   *
   * Two outcomes, deliberately different — and this is the pair MDRS-43's
   * AC-5 pins down:
   *   - an id with no card behind it is a 404, not a deny. It used to reach
   *     the UPSERT and trip the `flashcardId` FK as a 500, which leaked
   *     "no such card" through a server error.
   *   - an id whose deck the caller cannot read is `AuthzForbiddenError`.
   *     Any real card id used to answer 200 here, including one inside
   *     somebody else's private deck.
   *
   * SYSTEM_ADMIN is not exempt (MDRS-148): the başnazım reads another
   * person's private deck through the audited `deck.view` exception, and
   * recording study progress on it is a write that exception does not cover.
   */
  async replaceManyProgress(
    user: AuthenticatedUser,
    progress: CreateFlashcardProgressDto[]
  ): Promise<IFlashcardProgress[]> {
    const userId = user.sub;
    await this.assertProgressTargetsVisible(user, progress);

    // `userId` last, not first: it is the authenticated caller's id and must
    // win over anything the request body carries. This order is the only thing
    // enforcing that. `CreateFlashcardProgressDto` declaring no `userId` means
    // TypeScript never sees one, not that the property is removed: the route
    // binds `@Body(new ParseArrayPipe({ items: CreateFlashcardProgressDto }))`
    // (flashcard.controller.ts:152), which builds its own ValidationPipe from
    // those options alone and so inherits neither `whitelist` nor
    // `forbidNonWhitelisted`, while the global MedarisValidationPipe skips the
    // parameter outright — its metatype is the native `Array`. Measured: an
    // extra `userId` in a body element is neither stripped nor rejected and
    // arrives in `data`.
    const now = new Date();
    const rated = progress.filter((p) => p.rating !== undefined);
    const previous = new Map(
      (
        await this.cardRepo.findProgress(
          userId,
          rated.map((p) => p.flashcardId)
        )
      ).map((row) => [row.flashcardId, row.intervalDays])
    );

    const progressWithUser = progress.map((data) => {
      if (data.rating !== undefined) {
        // The server decides the state and the next time: a client that sends
        // both gets the rating's answer, so a stale status cannot win.
        const next = scheduleReview(
          data.rating,
          previous.get(data.flashcardId) ?? 0,
          now
        );
        return {
          flashcardId: data.flashcardId,
          status: next.status,
          dueAt: next.dueAt,
          reviewedAt: now,
          intervalDays: next.intervalDays,
          userId,
        };
      }
      // A bare status (the old toggle): no schedule, so a LEARNING card is due
      // now and a MASTERED one is not scheduled at all.
      return {
        flashcardId: data.flashcardId,
        status: data.status ?? FlashcardProgressStatus.NEW,
        dueAt: null,
        reviewedAt: now,
        intervalDays: 0,
        userId,
      };
    });

    return this.cardRepo.replaceManyProgress(progressWithUser);
  }

  /**
   * Today's study round of a deck for the caller (MDRS-165): the cards waiting
   * for a repeat, then a few the caller has not started, so a deck nobody has
   * opened yet is still something to study. The deck's visibility is the
   * route's `@Authz`; this only reads the caller's own progress.
   */
  async studyRound(deckId: string, userId: string): Promise<StudyRound> {
    const { due, fresh } = await this.cardRepo.findStudyQueue(deckId, userId, {
      due: STUDY_DUE_LIMIT,
      fresh: STUDY_NEW_LIMIT,
    });
    return {
      cards: [...due, ...fresh],
      dueCount: due.length,
      newCount: fresh.length,
    };
  }

  /**
   * Every card named in the body must exist and sit in a deck the caller may
   * read. De-duplicated first: a study session posts many cards from one
   * deck, and the ids repeat.
   *
   * The visibility rule is `FlashcardDeckService.assertVisibleTo`'s — author
   * always, anybody else only when the deck is public — applied to the
   * columns the join already carried back rather than re-read per deck.
   */
  private async assertProgressTargetsVisible(
    user: AuthenticatedUser,
    progress: CreateFlashcardProgressDto[]
  ): Promise<void> {
    const cardIds = [...new Set(progress.map((p) => p.flashcardId))];
    const rows = await this.cardRepo.findVisibilityByIds(cardIds, user.sub);
    const byCard = new Map(rows.map((r) => [r.cardId, r]));

    for (const cardId of cardIds) {
      const row = byCard.get(cardId);
      if (!row) throw new CardNotFoundError(cardId);
      // No context: GlobalExceptionFilter serialises it into the response,
      // and the parent deck id of a private card is not the caller's to see.
      if (row.authorId !== user.sub && !row.isPublic && !row.sharedWithViewer) {
        throw new AuthzForbiddenError();
      }
    }
  }

  async update(
    id: string,
    updates: IUpdateFlashcard
  ): Promise<IFlashcard | null> {
    return this.cardRepo.update(id, updates);
  }

  async delete(id: string): Promise<boolean> {
    return this.cardRepo.delete(id);
  }
}
