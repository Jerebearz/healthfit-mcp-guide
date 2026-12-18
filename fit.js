import { Decoder, Stream } from "@garmin/fitsdk";
import { hash } from "./sources.js";
export function analyze(records, start, edges) {
  if (
    !Array.isArray(edges) ||
    edges.some((e, i) => !Number.isFinite(e) || e <= 0 || e <= edges[i - 1])
  )
    throw Error();
  const zones = {
    upperExclusiveBpm: edges,
    observedSeconds: Array(edges.length + 1).fill(0),
    excludedSeconds: 0,
  };
  let prev,
    km = 1,
    last = +start,
    valid = true;
  const splits = [];
  let peak = 0,
    maxDropMeters = 0;
  for (const r of records) {
    const t = +r.timestamp;
    if (!Number.isFinite(t)) continue;
    if (prev) {
      const dt = (t - prev.timestamp) / 1000;
      if (dt > 0 && dt <= 10 && prev.heartRate > 0)
        zones.observedSeconds[
          edges.filter((e) => prev.heartRate >= e).length
        ] += dt;
      else zones.excludedSeconds += Math.max(dt, 0);
      if (dt < 0) valid = false;
    }
    if (Number.isFinite(r.distance)) {
      peak = Math.max(peak, r.distance);
      maxDropMeters = Math.max(maxDropMeters, peak - r.distance);
      if (maxDropMeters > 2) valid = false;
    }
    if (valid && r.distance >= km * 1000) {
      splits.push({
        km,
        observedAt: r.timestamp,
        overshootMeters: r.distance - km * 1000,
        elapsedSeconds: t > last ? (t - last) / 1000 : null,
      });
      last = t;
      if (r.distance >= ++km * 1000) valid = false;
    }
    prev = r;
  }
  return {
    splits: valid
      ? splits.map((s) => ({
          ...s,
          workoutMaxDistanceDropMeters: maxDropMeters,
        }))
      : [],
    zones: zones.observedSeconds.some(Boolean) ? zones : null,
  };
}
export function serializeFit(data) {
  return JSON.stringify(data, (_, value) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}
export function decode(bytes, edges) {
  const decoder = new Decoder(Stream.fromByteArray(bytes));
  if (!decoder.checkIntegrity()) throw Error();
  const { messages: m, errors } = decoder.read({
    applyScaleAndOffset: true,
    convertDatesToDates: true,
    convertTypesToStrings: true,
    expandComponents: true,
  });
  const s = m.sessionMesgs?.[0],
    records = m.recordMesgs ?? [];
  if (errors.length || !s?.startTime || m.sessionMesgs.length !== 1)
    throw Error();
  const { splits, zones } = analyze(records, s.startTime, edges);
  const id = hash(JSON.stringify([s.startTime, s.sport, s.subSport]));
  const revision = hash(hash(bytes) + JSON.stringify(edges) + "v1");
  const times = splits.map((x) => x.elapsedSeconds).filter(Boolean);
  const row = [
    id,
    revision,
    s.startTime.toISOString(),
    s.sport ?? null,
    s.subSport ?? null,
    s.totalDistance ?? null,
    s.totalTimerTime ?? null,
    s.avgHeartRate ?? null,
    times.length ? Math.min(...times) : null,
    JSON.stringify(zones),
  ];
  const pages = [];
  for (const [kind, items] of Object.entries({ ...m, splits })) {
    if (!Array.isArray(items)) continue;
    for (let i = 0; i < items.length; i += 100)
      pages.push([revision, kind, i, serializeFit(items.slice(i, i + 100))]);
  }
  return { row, pages };
}
