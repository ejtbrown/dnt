import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DynamoStore } from "../api/aws-store.js";
import {
  indexReceivedMail,
  mailObjectPrefix,
  sesMailId,
  type SesNotification,
} from "./mail.js";

const registry = new DynamoStore(process.env.TABLE_NAME!);
const inbox = new DynamoStore(process.env.MAIL_TABLE!);
const s3 = new S3Client({});

export async function handler(event: {
  Records: { eventSource: string; ses: SesNotification }[];
}) {
  for (const record of event.Records) {
    if (record.eventSource !== "aws:ses") continue;
    const id = record.ses.mail.messageId;
    if (!sesMailId.test(id)) continue;
    const stored = await indexReceivedMail(
      registry,
      inbox,
      process.env.MAIL_DOMAIN!,
      record.ses,
    );
    if (!stored)
      await s3.send(
        new DeleteObjectCommand({
          Bucket: process.env.MAIL_BUCKET!,
          Key: `${mailObjectPrefix}${id}`,
        }),
      );
  }
}
