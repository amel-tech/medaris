import {
  ASSIGNED_ROLES,
  type AuthenticatedUser,
  AuthGuard,
  Authz,
  AuthzGuard,
  AuthzPublic,
  type AuthzResolve,
  AuthzService,
  ENTITIES,
  PERMISSIONS,
  SelfGrantGuard,
} from "@medaris/common";
import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import {
  actingLevel,
  MADRASAH_HIDE_LADDER,
  mayRestoreHidden,
} from "../archive/hide-level";
import { CourseStatus } from "../course/domain/course-status.enum";
import { PublicRequest } from "../course/interfaces/authorized-request.interface";
import { SCOPE_TYPES } from "../database/schema/scope-type.schema";
import { AuthorizedRequest } from "../kosk/interfaces/authorized-request.interface";
import {
  PassivateScopeDto,
  PassivationImpactResponse,
} from "../passivation/dto/passivation.dto";
import {
  maskMadrasahForAnonymous,
  maskOverviewForAnonymous,
} from "./anonymous-mask";
import { CreateMadrasahDto } from "./dto/create-madrasah.dto";
import { MadrasahBadgeCountsResponse } from "./dto/madrasah-badge-counts-response.dto";
import {
  MADRASAH_STATUS_FILTERS,
  MadrasahDirectoryItemResponse,
  MadrasahDirectoryResponse,
  type MadrasahStatusFilter,
} from "./dto/madrasah-directory-response.dto";
import { MadrasahExploreResponse } from "./dto/madrasah-explore-response.dto";
import { MadrasahOverviewResponse } from "./dto/madrasah-overview-response.dto";
import { MadrasahResponse } from "./dto/madrasah-response.dto";
import {
  MadrasahCourseListItemResponse,
  MadrasahSettingsResponse,
  UpdateMadrasahSettingsDto,
} from "./dto/madrasah-settings.dto";
import { PaginatedMadrasahResponse } from "./dto/paginated-madrasah-response.dto";
import {
  HeadDelegationResponse,
  SetHeadMuderrisDto,
} from "./dto/set-head-muderris.dto";
import { UpdateMadrasahDto } from "./dto/update-madrasah.dto";
import { MadrasahNotFoundError } from "./errors/madrasah-not-found.error";
import type { IMadrasahDirectoryItem } from "./madrasah.repository.interface";
import { MadrasahService } from "./madrasah.service";

const MAX_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 100;

const EXPLORE_LEVELS = {
  ALL: "ALL",
  BEGINNER: "BEGINNER",
  INTERMEDIATE: "INTERMEDIATE",
  ADVANCED: "ADVANCED",
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Authorizes a `/madrasahs/:id…` route against that medrese, answering a
 * missing or malformed id as not-found first. Guards run before pipes, and
 * the role resolver reads a missing medrese as PUBLIC — which would turn
 * every restricted route on an unknown id into a 403 instead of a 404.
 */
export const byExistingMadrasah: AuthzResolve = async (req, moduleRef) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (
    !UUID_REGEX.test(id) ||
    !(await moduleRef.get(MadrasahService, { strict: false }).exists(id))
  ) {
    throw new MadrasahNotFoundError(id);
  }
  return { entity: ENTITIES.MADRASAH, id };
};

/**
 * No particular medrese: the list and the create route. The resolver reads a
 * non-UUID id as PUBLIC, which grants `madrasah.view` and nothing that
 * creates — `platform.madrasah_create` is no relationship's and no role's
 * default, so only SYSTEM_ADMIN's realm bypass and a Medaris nazımı who was
 * given it pass.
 */
const anyMadrasah: AuthzResolve = () => ({
  entity: ENTITIES.MADRASAH,
  id: "any",
});

/**
 * The medrese layer (MDRS-106, ADR-003). Every handler carries `@Authz`:
 * reading is open to anyone, with or without a token (MDRS-122), creating and deleting are
 * SYSTEM_ADMIN's, the rest belongs to the medrese's nazırs.
 */
@ApiTags("madrasahs")
@ApiBearerAuth()
@UseGuards(AuthGuard, AuthzGuard)
@Controller("madrasahs")
export class MadrasahController {
  constructor(
    private readonly madrasahService: MadrasahService,
    private readonly selfGrant: SelfGrantGuard,
    private readonly authz: AuthzService
  ) {}

  /**
   * The level the caller hides and restores a medrese at: the başnazım and a
   * Medaris nazımı holding `platform.madrasah_edit` as the platform, the
   * medrese's başmüderris (`madrasah.hide`) as the medrese.
   */
  private hideLevel(user: AuthenticatedUser, madrasahId: string) {
    return actingLevel(
      this.authz,
      user,
      { entity: ENTITIES.MADRASAH, id: madrasahId },
      MADRASAH_HIDE_LADDER,
      SCOPE_TYPES.MADRASAH
    );
  }

  /**
   * A hidden medrese stays open to the people above its courses: its
   * başmüderris and Medaris yönetimi, who may hide and restore it. Everyone
   * else, anonymous callers included, gets the 404 of a medrese that is not
   * there (MDRS-143; nazir/12: "siz ve Medaris yönetimi dışında herkese kapanır").
   */
  private mayOpenHidden(
    user: AuthenticatedUser | undefined,
    madrasahId: string
  ) {
    return async () =>
      user !== undefined &&
      (await this.authz.can(
        user,
        { entity: ENTITIES.MADRASAH, id: madrasahId },
        [PERMISSIONS.MADRASAH_HIDE, PERMISSIONS.PLATFORM_MADRASAH_EDIT]
      ));
  }

  /** A directory item with whether the caller may bring a hidden medrese back, by the ladder the restore asks. */
  private async withRestore(
    user: AuthenticatedUser,
    item: IMadrasahDirectoryItem
  ): Promise<MadrasahDirectoryItemResponse> {
    return {
      ...item,
      canRestore:
        item.hiddenLevel !== null &&
        (await mayRestoreHidden(
          this.authz,
          user,
          { entity: ENTITIES.MADRASAH, id: item.id },
          MADRASAH_HIDE_LADDER,
          item.hiddenLevel
        )),
    };
  }

  @ApiOperation({
    summary: "Get a paginated list of medreses",
    description: "Open to callers with no token (MDRS-122).",
    operationId: "getAllMadrasahs",
  })
  @ApiQuery({ name: "page", required: false, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiOkResponse({ type: PaginatedMadrasahResponse })
  @Get()
  @Authz(PERMISSIONS.MADRASAH_VIEW, anyMadrasah)
  @AuthzPublic()
  async findAll(
    @Req() request: PublicRequest,
    @Query("page", new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query("limit", new DefaultValuePipe(12), ParseIntPipe) limit: number
  ): Promise<PaginatedMadrasahResponse> {
    const safePage = page < 1 ? 1 : page;
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);
    const result = await this.madrasahService.findAll(safePage, safeLimit);
    return request.user
      ? result
      : { ...result, items: result.items.map(maskMadrasahForAnonymous) };
  }

  @ApiOperation({
    summary: "Get the medreses Keşfet lists",
    description:
      "Open to callers with no token (MDRS-122). Each medrese with its başmüderris's name and its listed courses (published, in a köşk the public list holds), by name. `level` and `field` keep the medreses with a listed course in a köşk of that level or ilim alanı; `q` matches the name, handle or description, or the başmüderris's name. Not paginated (MDRS-159).",
    operationId: "exploreMadrasahs",
  })
  @ApiQuery({ name: "q", required: false, type: String })
  @ApiQuery({
    name: "level",
    required: false,
    enum: ["ALL", "BEGINNER", "INTERMEDIATE", "ADVANCED"],
  })
  @ApiQuery({ name: "field", required: false, type: String })
  @ApiQuery({
    name: "madrasahId",
    required: false,
    type: String,
    format: "uuid",
  })
  @ApiOkResponse({ type: MadrasahExploreResponse, isArray: true })
  // Declared before `:id` so `explore` is not read as an id.
  @Get("explore")
  @Authz(PERMISSIONS.MADRASAH_VIEW, anyMadrasah)
  @AuthzPublic()
  async explore(
    @Query("q") q?: string,
    @Query("level", new ParseEnumPipe(EXPLORE_LEVELS, { optional: true }))
    level?: string,
    @Query("field") field?: string,
    @Query("madrasahId", new ParseUUIDPipe({ optional: true }))
    madrasahId?: string
  ): Promise<MadrasahExploreResponse[]> {
    return this.madrasahService.findExplore({
      // A repeated query key arrives as an array; only a single value is read.
      q: typeof q === "string" ? q.slice(0, 100) : undefined,
      level,
      field: typeof field === "string" ? field.trim() || undefined : undefined,
      madrasahId,
    });
  }

  @ApiOperation({
    summary: "Every medrese for the platform's table (the Medaris yönetimi)",
    description:
      "nizam/07: hidden and passive medreses too, each with its başmüderris, course count and hosting köşks, and the per-status counts the tabs show. The open list above leaves hidden medreses out; this one is the başnazım's and a Medaris nazımı's who holds one of the permissions the page acts on: `platform.madrasah_create` (Medrese aç), `platform.madrasah_edit` (Geri al) or `platform.head_muderris_manage` (Başmüderris ata).",
    operationId: "getMadrasahDirectory",
  })
  @ApiQuery({
    name: "status",
    required: false,
    enum: MADRASAH_STATUS_FILTERS,
    enumName: "MadrasahStatusFilter",
  })
  @ApiQuery({
    name: "q",
    required: false,
    type: String,
    description: "Part of the medrese's name, its handle or its başmüderris",
  })
  @ApiQuery({ name: "page", required: false, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiOkResponse({ type: MadrasahDirectoryResponse })
  @ApiForbiddenResponse()
  @Get("directory")
  // Every permission the page acts on opens it, and nizam's menu shows it for
  // the same three (MDRS-108): "Başmüderris ata" has no other screen.
  // `platform.madrasah_nazir_grant` acts on no row of it, so it opens nothing.
  @Authz(
    [
      PERMISSIONS.PLATFORM_MADRASAH_CREATE,
      PERMISSIONS.PLATFORM_MADRASAH_EDIT,
      PERMISSIONS.PLATFORM_HEAD_MUDERRIS_MANAGE,
    ],
    anyMadrasah
  )
  async directory(
    @Req() request: AuthorizedRequest,
    @Query(
      "status",
      new DefaultValuePipe("ALL"),
      new ParseEnumPipe(MADRASAH_STATUS_FILTERS)
    )
    status: MadrasahStatusFilter,
    @Query("q") q: string | undefined,
    @Query("page", new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query("limit", new DefaultValuePipe(25), ParseIntPipe) limit: number
  ): Promise<MadrasahDirectoryResponse> {
    const safePage = page < 1 ? 1 : page;
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);
    const directory = await this.madrasahService.directory(
      // A repeated query key arrives as an array; only a single value is read.
      {
        status,
        q: typeof q === "string" ? q.slice(0, MAX_SEARCH_LENGTH) : undefined,
      },
      safePage,
      safeLimit
    );
    return {
      ...directory,
      items: await Promise.all(
        directory.items.map((item) => this.withRestore(request.user, item))
      ),
    };
  }

  @ApiOperation({
    summary: "Get a medrese by ID",
    description: "Open to callers with no token (MDRS-122).",
    operationId: "getMadrasahById",
  })
  @ApiOkResponse({ type: MadrasahResponse })
  @ApiNotFoundResponse()
  @Get(":id")
  @Authz(PERMISSIONS.MADRASAH_VIEW, byExistingMadrasah)
  @AuthzPublic()
  async findById(
    @Req() request: PublicRequest,
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<MadrasahResponse> {
    const madrasah = await this.madrasahService.findOpenById(
      id,
      this.mayOpenHidden(request.user, id)
    );
    return request.user ? madrasah : maskMadrasahForAnonymous(madrasah);
  }

  @ApiOperation({
    summary: "Get what a medrese's page shows",
    description:
      "Open to callers with no token (MDRS-122). The medrese's published courses in listed köşks, each with its müderrisler, the caller's own enrollment state and the next session (never the meeting link); the köşks those courses are in; and the başmüderris.",
    operationId: "getMadrasahOverview",
  })
  @ApiOkResponse({ type: MadrasahOverviewResponse })
  @ApiNotFoundResponse()
  @Get(":id/overview")
  @Authz(PERMISSIONS.MADRASAH_VIEW, byExistingMadrasah)
  @AuthzPublic()
  async findOverview(
    @Req() request: PublicRequest,
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<MadrasahOverviewResponse> {
    const overview = await this.madrasahService.findOverview(
      id,
      request.user?.sub ?? null,
      this.mayOpenHidden(request.user, id)
    );
    return request.user ? overview : maskOverviewForAnonymous(overview);
  }

  @ApiOperation({
    summary: "Get the counts behind the nazır portal's menu badges",
    description:
      "For the medrese's nazırs (MDRS-183): the pending enrollment requests across its courses, and how many courses hold one. A hidden course is not counted. Unread notifications are the caller's own and come from `GET /notifications/unread-count`.",
    operationId: "getMadrasahBadgeCounts",
  })
  @ApiOkResponse({ type: MadrasahBadgeCountsResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  // `VIEW_MADRASAH_ANALYTICS` rather than `VIEW`, which every caller holds:
  // these are figures about the medrese's own applicants. It is read-only and
  // sits on the MADRASAH_NAZIR row alone, which makes it the narrowest scope
  // that already names the people who run the portal.
  @Get(":id/badge-counts")
  @Authz(PERMISSIONS.MADRASAH_STUDENTS_VIEW, byExistingMadrasah)
  async getBadgeCounts(
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<MadrasahBadgeCountsResponse> {
    return this.madrasahService.getBadgeCounts(id);
  }

  @ApiOperation({
    summary: "Open a medrese with its başmüderris (SYSTEM_ADMIN only)",
    description:
      "The medrese and the başmüderris's grant are written together. Without a `handle` one is made from the name.",
    operationId: "createMadrasah",
  })
  @ApiCreatedResponse({ type: MadrasahResponse })
  @ApiForbiddenResponse()
  @ApiConflictResponse({ description: "The handle is taken" })
  @Post()
  @Authz(PERMISSIONS.PLATFORM_MADRASAH_CREATE, anyMadrasah)
  async create(
    @Req() request: AuthorizedRequest,
    @Body() dto: CreateMadrasahDto
  ): Promise<MadrasahResponse> {
    await this.selfGrant.assertNotSelf(
      request.user,
      [dto.headMuderrisUserId],
      { entity: ENTITIES.MADRASAH, id: "new" },
      { role: ASSIGNED_ROLES.MEDRESE_BASMUDERRIS, always: true },
      "madrasah.create.head"
    );
    return this.madrasahService.open({
      ...dto,
      createdBy: request.user.sub,
    });
  }

  @ApiOperation({
    summary: "What the başmüderris handed on (SYSTEM_ADMIN only)",
    description:
      "nizam/22. The nazır roles and permissions the sitting başmüderris gave to others in this medrese and its courses that are still held, whoever holds them; `delegations` of the replacing call answers each. Empty when there is no başmüderris or nothing was handed on.",
    operationId: "getMadrasahHeadDelegations",
  })
  @ApiOkResponse({ type: HeadDelegationResponse, isArray: true })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Get(":id/head-muderris/delegations")
  @Authz(PERMISSIONS.PLATFORM_HEAD_MUDERRIS_MANAGE, byExistingMadrasah)
  async headDelegations(
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<HeadDelegationResponse[]> {
    return this.madrasahService.headDelegations(id);
  }

  @ApiOperation({
    summary: "Make a user the medrese's başmüderris (SYSTEM_ADMIN only)",
    description:
      "Replaces whoever heads it: their grants are revoked, not deleted. A passive medrese is active again. `delegations` answers what the replaced başmüderris handed on (Devral / Düşür), each row, what they gave the incoming başmüderris included; `endsAt` is the new one's Görev bitişi. Written to the audit log.",
    operationId: "setMadrasahHeadMuderris",
  })
  @ApiOkResponse({ type: MadrasahDirectoryItemResponse })
  @ApiBadRequestResponse({
    description:
      "DISMISS_DECISIONS_INCOMPLETE: a hand-on is unanswered or unknown; GRANT_EXPIRY_INVALID: the end is in the past",
  })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Put(":id/head-muderris")
  @Authz(PERMISSIONS.PLATFORM_HEAD_MUDERRIS_MANAGE, byExistingMadrasah)
  async setHeadMuderris(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SetHeadMuderrisDto
  ): Promise<MadrasahDirectoryItemResponse> {
    await this.selfGrant.assertNotSelf(
      request.user,
      [dto.userId],
      { entity: ENTITIES.MADRASAH, id },
      { role: ASSIGNED_ROLES.MEDRESE_BASMUDERRIS, always: true },
      "madrasah.head_muderris.set"
    );
    // Taking over a row given to oneself makes it a row one gave oneself, with
    // no one to answer for it (owner, d-1004: no self-grant on any path).
    await this.selfGrant.assertNotSelf(
      request.user,
      await this.madrasahService.takeOverRecipients(dto.delegations ?? []),
      { entity: ENTITIES.MADRASAH, id },
      { always: true },
      "madrasah.head_muderris.take_over"
    );
    return this.withRestore(
      request.user,
      await this.madrasahService.setHeadMuderris(
        id,
        dto.userId.toLowerCase(),
        request.user.sub,
        {
          endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          decisions: dto.delegations,
        }
      )
    );
  }

  @ApiOperation({
    summary: "Hide a medrese (its başmüderris)",
    description:
      'nazir/12\'s "Medreseyi gizle". The medrese leaves every list and its page closes, and so do its courses, all at once; nothing is deleted. The köşks that host its courses stay. The level that hid it, or one above, brings it back (`POST …/restore`): the başmüderris what they hid, the Medaris administration anything. 409 (MADRASAH_ALREADY_HIDDEN) when it is hidden. Written to the audit log.',
    operationId: "hideMadrasah",
  })
  @ApiOkResponse({ type: MadrasahDirectoryItemResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: "MADRASAH_ALREADY_HIDDEN" })
  @Post(":id/hide")
  @HttpCode(HttpStatus.OK)
  // `madrasah.hide` is the başmüderris's by role default and no grant carries
  // it: hiding the whole medrese is not part of "change the settings", which a
  // nazır can be given (review M3).
  @Authz(
    [PERMISSIONS.MADRASAH_HIDE, PERMISSIONS.PLATFORM_MADRASAH_EDIT],
    byExistingMadrasah
  )
  async hide(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<MadrasahDirectoryItemResponse> {
    return this.withRestore(
      request.user,
      await this.madrasahService.hide(
        id,
        request.user.sub,
        await this.hideLevel(request.user, id)
      )
    );
  }

  @ApiOperation({
    summary: "What taking a medrese out of service takes along",
    description:
      "nizam/07, MDRS-227. The courses below the medrese, in every köşk, how many have a müderris in the post now, the talebe enrolled, the live sessions in the next days and the başmüderris who leaves, with the `confirmation` to post to `deactivate`. 200 with `alreadyPassive` when it is passive already. The Medaris başnazımı and a Medaris nazımı holding `platform.madrasah_edit`; the başmüderris does not passivate their own medrese.",
    operationId: "getMadrasahDeactivationPreview",
  })
  @ApiOkResponse({ type: PassivationImpactResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Get(":id/deactivation-preview")
  @Authz(PERMISSIONS.PLATFORM_MADRASAH_EDIT, byExistingMadrasah)
  async deactivationPreview(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<PassivationImpactResponse> {
    return this.madrasahService.previewDeactivation(id, request.user.sub);
  }

  @ApiOperation({
    summary: "Take a medrese out of service (Medaris yönetimi)",
    description:
      "nizam/07, MDRS-227. The medrese becomes passive and its başmüderris is taken off the post; every course below it closes, in every köşk. Nothing is hidden or deleted, the nazırlar and every grant stay, and appointing a başmüderris opens it again. The body carries the `confirmation` of the preview the person read: the impact is measured again and a token that is not for these numbers and this caller is 409 (PASSIVATION_IMPACT_CHANGED, with the fresh preview in `context.impact`) and writes nothing. 409 (MADRASAH_ALREADY_PASSIVE) when it is passive already. Written to the audit log with the başmüderris removed and the impact confirmed.",
    operationId: "deactivateMadrasah",
  })
  @ApiOkResponse({ type: MadrasahDirectoryItemResponse })
  @ApiBadRequestResponse({ description: "No confirmation" })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: "MADRASAH_ALREADY_PASSIVE or PASSIVATION_IMPACT_CHANGED",
  })
  @Post(":id/deactivate")
  @HttpCode(HttpStatus.OK)
  @Authz(PERMISSIONS.PLATFORM_MADRASAH_EDIT, byExistingMadrasah)
  async deactivate(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: PassivateScopeDto
  ): Promise<MadrasahDirectoryItemResponse> {
    return this.withRestore(
      request.user,
      await this.madrasahService.deactivate(
        id,
        request.user.sub,
        dto.confirmation
      )
    );
  }

  @ApiOperation({
    summary: "Bring a hidden medrese back (by the level that hid it, or above)",
    description:
      "The courses hidden with it come back too. By the kademe rule the bans follow: the level that hid it or any level above it (the medrese's başmüderris for what they hid, the Medaris administration for anything); 403 ARCHIVE_RESTORE_LEVEL names both levels otherwise. 409 (MADRASAH_NOT_HIDDEN) when it is not hidden.",
    operationId: "restoreMadrasah",
  })
  @ApiOkResponse({ type: MadrasahDirectoryItemResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: "MADRASAH_NOT_HIDDEN" })
  @Post(":id/restore")
  @HttpCode(HttpStatus.OK)
  @Authz(
    [PERMISSIONS.MADRASAH_HIDE, PERMISSIONS.PLATFORM_MADRASAH_EDIT],
    byExistingMadrasah
  )
  async restore(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<MadrasahDirectoryItemResponse> {
    return this.withRestore(
      request.user,
      await this.madrasahService.restore(
        id,
        request.user.sub,
        await this.hideLevel(request.user, id)
      )
    );
  }

  @ApiOperation({
    summary: "Update a medrese (its nazırs)",
    operationId: "updateMadrasah",
  })
  @ApiOkResponse({ type: MadrasahResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: "The handle is taken" })
  @Patch(":id")
  @Authz(
    [PERMISSIONS.MADRASAH_SETTINGS_EDIT, PERMISSIONS.PLATFORM_MADRASAH_EDIT],
    byExistingMadrasah
  )
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateMadrasahDto
  ): Promise<MadrasahResponse> {
    return this.madrasahService.update(id, dto);
  }

  @ApiOperation({
    summary: "Get the medrese's settings (its başmüderris)",
    description:
      "nazir/04: the name and description, the three policies (all off until the first save) and who saved last. Not part of `GET /madrasahs/:id`, which anyone reads.",
    operationId: "getMadrasahSettings",
  })
  @ApiOkResponse({ type: MadrasahSettingsResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Get(":id/settings")
  @Authz(PERMISSIONS.MADRASAH_SETTINGS_EDIT, byExistingMadrasah)
  async getSettings(
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<MadrasahSettingsResponse> {
    return this.madrasahService.getSettings(id);
  }

  @ApiOperation({
    summary: "Save the medrese's settings (its başmüderris)",
    description:
      "nazir/04's Kaydet. Only what is sent changes; a blank `description` clears it. Written to the audit log with what changed, and `updatedAt`/`updatedBy` move — unless nothing changed. `alwaysApproval` takes effect at once: every enrollment in the medrese's courses waits for approval from then on.",
    operationId: "updateMadrasahSettings",
  })
  @ApiOkResponse({ type: MadrasahSettingsResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Patch(":id/settings")
  @Authz(PERMISSIONS.MADRASAH_SETTINGS_EDIT, byExistingMadrasah)
  async updateSettings(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateMadrasahSettingsDto
  ): Promise<MadrasahSettingsResponse> {
    return this.madrasahService.updateSettings(id, dto, request.user.sub);
  }

  @ApiOperation({
    summary: "The medrese's courses (its başmüderris)",
    description:
      "nazir/07's table and nazir/04's \"Politikaların uygulandığı dersler\": drafts and published courses, a hidden one not, by title. Each with its köşk, the enrolled and the waiting talebe, and its müderrisler (the imam marked, with the account and e-mail a change of the list needs). `koskId` and `status` narrow the list.",
    operationId: "getMadrasahCourses",
  })
  @ApiQuery({ name: "koskId", required: false, type: String, format: "uuid" })
  @ApiQuery({ name: "status", required: false, enum: CourseStatus })
  @ApiOkResponse({ type: MadrasahCourseListItemResponse, isArray: true })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Get(":id/courses")
  @Authz(
    [
      PERMISSIONS.MADRASAH_COURSE_OPEN,
      PERMISSIONS.MADRASAH_COURSE_HIDE,
      PERMISSIONS.MADRASAH_MUDERRIS_MANAGE,
    ],
    byExistingMadrasah
  )
  async findCourses(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("koskId", new ParseUUIDPipe({ optional: true })) koskId?: string,
    @Query("status", new ParseEnumPipe(CourseStatus, { optional: true }))
    status?: CourseStatus
  ): Promise<MadrasahCourseListItemResponse[]> {
    return this.madrasahService.findCourseList(id, { koskId, status });
  }

  @ApiOperation({
    summary: "Delete a medrese (SYSTEM_ADMIN only)",
    description:
      "Its nazır list and hosting rights go with it; its courses stay in their köşks with no medrese. Nazırs cannot delete (MDRS-124). Written to the audit log as `madrasah.delete`, naming the caller (MDRS-143).",
    operationId: "deleteMadrasah",
  })
  @ApiOkResponse({ type: Boolean })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  @Delete(":id")
  @Authz(PERMISSIONS.MADRASAH_DELETE, byExistingMadrasah)
  async delete(
    @Req() request: AuthorizedRequest,
    @Param("id", ParseUUIDPipe) id: string
  ): Promise<boolean> {
    return this.madrasahService.delete(id, request.user.sub);
  }
}
