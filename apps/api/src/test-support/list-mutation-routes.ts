import { API_MOUNTS } from "../app.js";
import { enumerateRoutes } from "./routes.js";

for (const route of enumerateRoutes(API_MOUNTS)) {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(route.method)) console.log(route.key);
}
