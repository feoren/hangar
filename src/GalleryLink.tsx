import { useGalleryAvailable, openGallery } from "./galleryStore";
import type { GalleryKind } from "./gallery";
import { useT } from "./i18n";

/**
 * A quiet line on the Settings pages for programs, sub-agents and skills that opens the community
 * gallery on that kind. Not drawn when the chosen server has no gallery.
 */
export function GalleryLink({ kind }: { kind: GalleryKind }) {
  const t = useT();
  const offered = useGalleryAvailable();
  if (!offered) return null;
  return (
    <p className="gallery-link">
      <button
        type="button"
        className="link-button"
        onClick={() => {
          openGallery("browse", kind);
        }}
      >
        {t("gallery.browseLink")}
      </button>
    </p>
  );
}
