import { isUuid } from "@medaris/services/file-proxy";
import {
  createServerTedrisatAPIs,
  ResponseError,
} from "@medaris/services/tedrisat";
import { env } from "~/env";
import { viewReportFrom } from "~/features/courses/watch-progress-model";
import { getAccessToken } from "~/lib/auth";

/**
 * The watch page's counter (MDRS-248, the "sayaç"): where the recording's
 * player is, sent to tedrisat's `PUT /lessons/:id/view` with the session's
 * token, which never reaches the browser.
 *
 * A route handler, not a Server Action, on purpose ("video ileri sarınca geri
 * atıyor"). The report goes every 15 seconds, and when `proxy.ts` renews the
 * session cookie under a Server Action (its check runs once a minute), Next
 * counts the cookie as changed and renders the page again in the action's
 * answer. That render signed the Bunny link anew, the frame loaded again and
 * the player started over. A route handler's answer renders nothing.
 * `keepalive` lets the last report of a page being left still arrive.
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isUuid(id)) {
    return Response.json({ code: "NOT_FOUND" }, { status: 404 });
  }
  const accessToken = await getAccessToken();
  if (!accessToken) {
    return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  }
  const report = viewReportFrom(await request.json().catch(() => null));
  if (!report) {
    return Response.json({ code: "BAD_REQUEST" }, { status: 400 });
  }
  try {
    const { lessons } = await createServerTedrisatAPIs(
      accessToken,
      env.TEDRISAT_API_BASE_URL
    );
    const view = await lessons.recordLessonView({
      id,
      recordLessonViewDto: report,
    });
    // Dates go out as ISO strings; the generated `…ToJSON` cannot take a
    // record not yet completed (`completedAt: null`).
    return Response.json(view, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof ResponseError) {
      return Response.json(
        { code: "UPSTREAM" },
        { status: error.response.status }
      );
    }
    throw error;
  }
}
