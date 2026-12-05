import { NextResponse } from "next/server";
import { IngestPayloadSchema } from "@analytics/shared";
import { verifyIngestToken } from "@/lib/auth";
import { getDb, getEnv } from "@/lib/d1";
import { IngestError, ingestBatch } from "@/lib/ingest";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const env = getEnv();

  const authorized = await verifyIngestToken(
    request.headers.get("authorization"),
    env.INGEST_TOKEN,
  );
  if (!authorized) {
    return NextResponse.json(
      { error: "unauthorized", message: "Неверный или отсутствующий Bearer-токен" },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = IngestPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "validation_failed",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 422 },
    );
  }

  try {
    const result = await ingestBatch(getDb(), parsed.data);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof IngestError) {
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: error.status },
      );
    }
    console.error("ingest failed", error);
    return NextResponse.json(
      {
        error: "ingest_failed",
        message: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export function GET(): Response {
  return NextResponse.json(
    { error: "method_not_allowed", message: "Используйте POST с JSON-телом" },
    { status: 405 },
  );
}
