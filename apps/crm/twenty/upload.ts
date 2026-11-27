// Evidence upload: the flow described by the live Twenty schema. Every failure is returned, never thrown.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TwentyClient } from "./client.ts";
import { asObject, type JsonObject } from "./json.ts";

const ATTACHMENT_FILE_FIELD = "20202020-15db-460e-8166-c7b5d87ad4be";
const ATTACHMENT_FIELDS = "id name targetResearchStepId fileCategory file { fileId label }";
const IMAGE_TYPES = new Set(["png", "jpg", "jpeg", "webp"]);

export type UploadResult = {
  readonly uploaded: string[];
  readonly errors: { readonly name: string; readonly error: string }[];
};

/** Where an attachment hangs: the research row it was produced for, or the one signal it proves. */
export type UploadTarget =
  | { readonly kind: "step"; readonly id: string }
  | { readonly kind: "signal"; readonly id: string };

/** What is already attached there, so the same name is not uploaded twice. */
function targetFilter(target: UploadTarget): JsonObject {
  return target.kind === "step" ? { targetResearchStepId: { eq: target.id } } : { targetResearchSignalId: { eq: target.id } };
}

function targetData(target: UploadTarget): JsonObject {
  return target.kind === "step" ? { targetResearchStepId: target.id } : { targetResearchSignalId: target.id };
}

function fileCategory(name: string): "IMAGE" | "OTHER" {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_TYPES.has(extension) ? "IMAGE" : "OTHER";
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

export async function uploadEvidence(client: TwentyClient, folder: string, target: UploadTarget, names: readonly string[]): Promise<UploadResult> {
  const uploaded: string[] = [];
  const errors: { name: string; error: string }[] = [];
  if (names.length === 0) return { uploaded, errors };
  const existing = new Set(
    (await client.listAll("attachments", "Attachment", ATTACHMENT_FIELDS, targetFilter(target)))
      .map((row) => String(row["name"])),
  );
  for (const name of names) {
    if (existing.has(name)) continue;
    try {
      const bytes = await readFile(join(folder, name));
      const created = await client.metadata(
        `mutation($filename: String!, $size: Float!, $fileFolder: FileFolder!) {
          createFileUpload(filename: $filename, size: $size, fileFolder: $fileFolder, fieldMetadataUniversalIdentifier: "${ATTACHMENT_FILE_FIELD}") {
            fileId uploadUrl contentType
          } }`,
        { filename: name, size: bytes.length, fileFolder: "FilesField" },
      );
      const upload = asObject(created["createFileUpload"]);
      const fileId = upload?.["fileId"];
      const uploadUrl = upload?.["uploadUrl"];
      if (typeof fileId !== "string" || typeof uploadUrl !== "string") throw new Error("Twenty did not return an upload URL");
      const contentType = upload?.["contentType"];
      await client.put(uploadUrl, bytes, typeof contentType === "string" ? contentType : "application/octet-stream");
      await client.metadata(`mutation($fileId: String!) { completeFileUpload(fileId: $fileId) { id path url } }`, { fileId });
      const data: JsonObject = {
        name,
        file: [{ fileId, label: name }],
        fileCategory: fileCategory(name),
        ...targetData(target),
      };
      await client.gql(`mutation($data: AttachmentCreateInput!) { createAttachment(data: $data) { id } }`, { data });
      uploaded.push(name);
    } catch (error) {
      errors.push({ name, error: errorText(error) });
    }
  }
  return { uploaded, errors };
}
