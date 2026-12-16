import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { convert } from "html-to-text";
import PostalMime from "postal-mime";
import { mailObjectPrefix, sesMailId } from "./mail.js";

const maxMime = 4 * 1024 * 1024;
const maxText = 24_000;

export function mailTextReader(bucket: string, client = new S3Client({})) {
  return async (id: string) => {
    if (!sesMailId.test(id)) return null;
    let data: Uint8Array;
    try {
      const object = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: `${mailObjectPrefix}${id}`,
          Range: `bytes=0-${maxMime}`,
        }),
      );
      if (!object.Body) return null;
      if ((object.ContentLength ?? Infinity) > maxMime) {
        if ("destroy" in object.Body) object.Body.destroy();
        return null;
      }
      data = await object.Body.transformToByteArray();
    } catch (error) {
      if (
        error instanceof Error &&
        ["NoSuchKey", "InvalidRange"].includes(error.name)
      )
        return null;
      throw error;
    }
    try {
      const mail = await PostalMime.parse(data, {
        maxNestingDepth: 20,
        maxHeadersSize: 128_000,
        forceRfc822Attachments: true,
      });
      const text =
        mail.text?.trim() ||
        convert(mail.html ?? "", {
          wordwrap: false,
          selectors: [
            { selector: "img", format: "skip" },
            { selector: "script", format: "skip" },
            { selector: "style", format: "skip" },
          ],
        }).trim();
      return text.slice(0, maxText);
    } catch {
      return null;
    }
  };
}
