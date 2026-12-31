// The city the harvest works now: the first one the setting `harvest.cities` lists that is not done yet.
import { harvestCities } from "../settings.ts";
import { cities, type City } from "./geometry.ts";

export function currentCity(done: ReadonlySet<string>): City | undefined {
  const names = harvestCities.get();
  // Two places can share a name; both are worked then.
  const wanted = names.length === 0 ? cities() : names.flatMap((name) => cities().filter((city) => city.name === name));
  return wanted.find((city) => !done.has(city.id));
}
