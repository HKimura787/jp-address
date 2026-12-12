import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./HitMap.css";

type MapHit = { address: string; latitude?: number; longitude?: number };
type HitMapProps = {
  points: MapHit[];
  selected: number | null;
  onSelect: (index: number | null) => void;
};

export function HitMap({ points, selected, onSelect }: HitMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const pick = useRef(onSelect);
  const focus = useRef<(index: number | null) => void>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const located = points.flatMap(({ address, latitude, longitude }, index) =>
    latitude != null && longitude != null && Math.abs(latitude) <= 85 && Math.abs(longitude) <= 180
      ? [{ index, address, latitude, longitude }]
      : [],
  );
  // Keep the viewport when unrelated form fields or a freshly mapped array change.
  const signature = JSON.stringify(located);
  useEffect(() => {
    pick.current = onSelect;
  }, [onSelect]);
  useEffect(() => {
    const root = container.current;
    if (!root || !located.length) return;
    setFailed(false);
    const map = L.map(root, { scrollWheelZoom: false, zoomControl: true, minZoom: 2, maxZoom: 18 });
    const tiles = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", {
      maxZoom: 18,
      referrerPolicy: "no-referrer",
      attribution:
        '<a href="https://maps.gsi.go.jp/development/ichiran.html#std" target="_blank" rel="noreferrer">国土地理院（地理院タイル）</a>',
    });
    // Coastal views can include tiles outside GSI coverage. Don't obscure a
    // working map because one of its peripheral tiles was unavailable.
    let loaded = 0;
    let errors = 0;
    const reset = () => {
      loaded = errors = 0;
    };
    const success = () => {
      loaded++;
    };
    const failure = () => {
      errors++;
    };
    const report = () => setFailed(loaded === 0 && errors > 0);
    const listeners = { loading: reset, tileload: success, tileerror: failure, load: report };
    tiles.on(listeners);
    tiles.addTo(map);
    const markers = new Map<number, L.Marker>();
    const bounds = L.latLngBounds([]);
    for (const { index, address, latitude, longitude } of located) {
      const label = String(index + 1) + "　" + address;
      const pin = L.divIcon({
        className: "hit-pin",
        html: String(index + 1),
        iconSize: located.length > 12 && root.clientWidth < 500 ? [21, 21] : [28, 28],
        iconAnchor: located.length > 12 && root.clientWidth < 500 ? [10, 10] : [14, 14],
      });
      const marker = L.marker([latitude, longitude], { icon: pin, title: label, riseOnHover: true });
      marker.bindTooltip(Object.assign(document.createElement("span"), { textContent: label }), {
        direction: "top",
        offset: [0, -15],
      });
      marker.on("click", () => pick.current(index));
      marker.addTo(map);
      markers.set(index, marker);
      bounds.extend(marker.getLatLng());
    }
    let active: L.Marker | undefined;
    focus.current = (index) => {
      active?.closeTooltip();
      active?.setZIndexOffset(0);
      active?.getElement()?.classList.remove("chosen");
      active = index === null ? undefined : markers.get(index);
      if (active) {
        map.setView(active.getLatLng(), Math.max(map.getZoom() || 0, 16), { animate: false });
        active.setZIndexOffset(2000);
        active.getElement()?.classList.add("chosen");
        active.openTooltip();
      } else {
        map.fitBounds(bounds, {
          paddingTopLeft: [40, 60],
          paddingBottomRight: [40, 40],
          maxZoom: 16,
          animate: false,
        });
      }
    };
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: true, animate: false });
      if (!active) focus.current?.(null);
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
      focus.current = undefined;
      tiles.off(listeners);
      map.remove();
    };
  }, [signature, attempt]);
  useEffect(() => {
    focus.current?.(selected);
  }, [selected, signature, attempt]);
  if (!located.length) return null;

  return (
    <div className="hit-map">
      <div ref={container} className="hit-map-canvas" role="region" aria-label="検索結果の地理院地図" />
      <button
        type="button"
        className="hit-map-reset"
        onClick={() => {
          focus.current?.(null);
          onSelect(null);
        }}
      >
        全体を表示
      </button>
      {failed && (
        <div role="status" className="hit-map-error">
          背景地図を読み込めませんでした
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            再試行
          </button>
        </div>
      )}
    </div>
  );
}
