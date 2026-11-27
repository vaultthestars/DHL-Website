/** OpenStreetMap view — city pins + colored migration arcs. */

import React, { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { FamilyTreeData } from "../lib/familyTreeStore";
import {
  buildFamilyMapData,
  collectCityNames,
  curvedArcLatLngs,
  geocodeCities,
  type MapCityPin,
  type MapMigrationArc,
} from "../lib/familyTreeMapData";

type Props = {
  data: FamilyTreeData;
  onSelectPerson: (id: string) => void;
};

export function FamilyTreeMapView({ data, onSelectPerson }: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const onSelectPersonRef = useRef(onSelectPerson);
  const fittedForKeyRef = useRef<string | null>(null);
  const [status, setStatus] = useState<string>("Resolving cities…");
  const [error, setError] = useState<string | null>(null);
  const [pins, setPins] = useState<MapCityPin[]>([]);
  const [arcs, setArcs] = useState<MapMigrationArc[]>([]);
  const [unresolved, setUnresolved] = useState<string[]>([]);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  useEffect(() => {
    onSelectPersonRef.current = onSelectPerson;
  }, [onSelectPerson]);

  // Stable fingerprint so parent re-renders don't re-geocode / redraw forever.
  const cityKey = useMemo(() => {
    const names = collectCityNames(data).slice().sort();
    return names.join("\n");
  }, [data]);

  const cityNames = useMemo(
    () => (cityKey ? cityKey.split("\n") : []),
    [cityKey]
  );

  // Fingerprint city timelines (not updatedAt) so physics saves don't rebuild the map.
  const dataFingerprint = useMemo(() => {
    const field = data.schema.find((f) => f.type === "citylist");
    if (!field) {
      return cityKey;
    }
    const parts = data.nodes.map((n) => {
      const raw = n.fields[field.id];
      const stays = Array.isArray(raw) ? raw : [];
      const stayKey = stays
        .map(
          (s: { city?: string; start?: string; end?: string }) =>
            `${s.city || ""}|${s.start || ""}|${s.end || ""}`
        )
        .join(";");
      return `${n.id}:${n.generation ?? 0}:${stayKey}`;
    });
    return `${cityKey}::${parts.join("/")}`;
  }, [data, cityKey]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setStatus("Resolving cities…");
    setProgress(null);

    void (async () => {
      try {
        const coords = await geocodeCities(cityNames, (done, total) => {
          if (!cancelled) {
            setProgress({ done, total });
          }
        });
        if (cancelled) {
          return;
        }
        const built = buildFamilyMapData(data, coords);
        setPins(built.pins);
        setArcs(built.arcs);
        setUnresolved(built.unresolved);
        if (!built.pins.length) {
          setStatus(
            cityNames.length
              ? "No cities could be located on the map."
              : "No city stays yet — add cities in a person’s Cities lived in field."
          );
        } else {
          setStatus(
            `${built.pins.length} cities · ${built.arcs.length} moves` +
              (built.unresolved.length
                ? ` · ${built.unresolved.length} unresolved`
                : "")
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Map load failed");
          setStatus("Map unavailable");
        }
      } finally {
        if (!cancelled) {
          setProgress(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // dataFingerprint covers city/stay changes; avoid depending on `data` object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataFingerprint, cityNames]);

  // Init map once
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || mapRef.current) {
      return;
    }
    const map = L.map(el, {
      zoomControl: true,
      attributionControl: true,
      worldCopyJump: true,
      scrollWheelZoom: true,
      dragging: true,
      doubleClickZoom: true,
      boxZoom: true,
      keyboard: true,
    }).setView([30, 0], 2);

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · Geocoding <a href="https://open-meteo.com">Open-Meteo</a>',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = group;

    const onResize = () => map.invalidateSize();
    window.addEventListener("resize", onResize);
    requestAnimationFrame(() => map.invalidateSize());

    return () => {
      window.removeEventListener("resize", onResize);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      fittedForKeyRef.current = null;
    };
  }, []);

  // Draw pins + arcs when map data changes — preserve camera unless pins are new.
  useEffect(() => {
    const map = mapRef.current;
    const group = layerRef.current;
    if (!map || !group) {
      return;
    }
    group.clearLayers();

    arcs.forEach((arc) => {
      const latlngs = curvedArcLatLngs(arc.from, arc.to).map(
        (p) => [p.lat, p.lng] as L.LatLngExpression
      );
      L.polyline(latlngs, {
        color: arc.color,
        weight: 2.4,
        opacity: 0.78,
        lineCap: "round",
        className: "family-tree-map__arc",
      })
        .bindPopup(
          `<strong>${escapeHtml(arc.personName)}</strong><br/>${escapeHtml(
            arc.fromCity
          )} → ${escapeHtml(arc.toCity)}`
        )
        .addTo(group);
    });

    pins.forEach((pin) => {
      const marker = L.circleMarker([pin.lat, pin.lng], {
        radius: 7,
        color: "#3a3028",
        weight: 1.5,
        fillColor: "#d4a574",
        fillOpacity: 0.95,
      });
      const list = pin.people
        .map(
          (p) =>
            `<button type="button" data-person="${escapeAttr(
              p.id
            )}" class="family-tree-map__person-link">${escapeHtml(
              p.name
            )}</button>`
        )
        .join("");
      marker.bindPopup(
        `<div class="family-tree-map__popup"><strong>${escapeHtml(
          pin.city
        )}</strong><div class="family-tree-map__people">${list}</div></div>`
      );
      marker.on("popupopen", () => {
        const popupEl = marker.getPopup()?.getElement();
        if (!popupEl) {
          return;
        }
        popupEl.querySelectorAll("[data-person]").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.preventDefault();
            const id = (btn as HTMLElement).getAttribute("data-person");
            if (id) {
              onSelectPersonRef.current(id);
            }
          });
        });
      });
      marker.addTo(group);
    });

    const pinKey = pins
      .map((p) => p.key)
      .sort()
      .join("|");
    if (pins.length && fittedForKeyRef.current !== pinKey) {
      const bounds = L.latLngBounds(pins.map((p) => [p.lat, p.lng]));
      map.fitBounds(bounds.pad(0.28), { animate: false, maxZoom: 6 });
      fittedForKeyRef.current = pinKey;
    }
  }, [pins, arcs]);

  return (
    <div className="family-tree__map-wrap">
      <div className="family-tree__map-status">
        <span>{status}</span>
        {progress ? (
          <span className="family-tree__map-progress">
            {progress.done}/{progress.total}
          </span>
        ) : null}
        {unresolved.length ? (
          <span
            className="family-tree__map-unresolved"
            title={unresolved.join(", ")}
          >
            Couldn’t place: {unresolved.slice(0, 4).join(", ")}
            {unresolved.length > 4 ? "…" : ""}
          </span>
        ) : null}
      </div>
      {error ? <p className="family-tree__map-error">{error}</p> : null}
      <div className="family-tree__map-canvas" ref={wrapRef} />
    </div>
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, "&#39;");
}
