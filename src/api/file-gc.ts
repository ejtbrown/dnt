import { DynamoStore } from "./aws-store.js";
import { configuredFiles } from "./file-storage.js";
import { ProjectFiles } from "./project-files.js";

const files = new ProjectFiles(
  new DynamoStore(process.env.TABLE_NAME!),
  configuredFiles(),
  "",
);
export const handler = async (event:{time?:string}) => {
  const time=new Date(event.time??"");
  if(!Number.isFinite(time.getTime())||time.getUTCMinutes()%15!==0)return;
  await files.garbageCollect();
};
