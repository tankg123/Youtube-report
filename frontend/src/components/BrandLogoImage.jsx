import { useState } from "react";
// Source: https://www.gstatic.com/youtube/app_shell/icon_new_content_owner_picker_active_2x.png
import contentOwnerIcon from "../assets/icon_new_content_owner_picker_active_2x.png";

export default function BrandLogoImage({ src = contentOwnerIcon, alt = "ANS Network" }) {
  const [failedSrc, setFailedSrc] = useState(null);

  const initials = String(alt).trim().split(/\s+/).filter(Boolean).slice(0, 3)
    .map((word) => Array.from(word)[0]).join("").toUpperCase() || "ANS";

  if (failedSrc === src) {
    return (
      <span
        role="img"
        aria-label={alt}
        className="inline-flex h-full w-full shrink-0 items-center justify-center rounded-full bg-slate-700 text-white text-xs font-black"
      >
        {initials}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      className="h-full w-full object-cover"
      onError={() => setFailedSrc(src)}
      onLoad={() => setFailedSrc(null)}
    />
  );
}
