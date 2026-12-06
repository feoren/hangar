import { useEffect } from "react";

import { accountButtonText, isSignedIn } from "./account";
import type { Appearance, AppearanceSetting } from "./appearance";
import { AppearanceQuickMenu } from "./AppearanceQuickMenu";
import { Avatar, PersonAvatar } from "./Avatar";
import { useT } from "./i18n";
import { GearIcon, TeamIcon } from "./icons";
import { formatShortcut, SHORTCUT_LABELS } from "./shortcuts";
import { personName, releaseRequests } from "./team";
import { meInitials, pillLabel, pillText, teamPill, type OnlinePerson } from "./teamOverview";
import { useAccount, useAccountAvatar } from "./useAccount";
import { loadTeamStatuses, useTeam } from "./useTeam";

/** Online teammates shown as faces in the team pill; the count in its text says the rest. */
const MAX_FACES = 3;

/**
 * The sidebar's last row: who is signed in (a plain button: signed out it opens the Team window to
 * sign in, signed in Settings, Account; in a narrow sidebar only the avatar), the team pill (the
 * faces of who is online, or its state mark, and a short state text, the names in its tooltip;
 * opens the Team window), the
 * appearance menu, the support link and Settings. The rail shows the same as icons.
 */
export function SidebarFooter(props: {
  collapsed: boolean;
  teamOpen: boolean;
  onToggleTeam: () => void;
  /** Settings on the Account section: where the signed-in person signs out. */
  onOpenAccount: () => void;
  onOpenSettings: () => void;
  /** The appearance on screen ("System" resolved) and the stored choice, for the quick menu. */
  appearance: Appearance;
  appearanceSetting: AppearanceSetting;
  /** What "System" would show right now. */
  systemAppearance: Appearance;
  onAppearance: (setting: AppearanceSetting) => void;
  /** Settings on the accent row of Settings > Appearance, which simple mode shows only then. */
  onAppearanceSettings: () => void;
}) {
  const t = useT();
  const { view, projects } = useAccount();
  const avatar = useAccountAvatar();
  const teamStore = useTeam();

  // The pill needs the projects' states even before the Team window was ever opened.
  useEffect(() => {
    if (projects !== null) loadTeamStatuses(projects.map((project) => project.id));
  }, [projects]);

  const signedIn = isSignedIn(view);
  const user = view?.state.kind === "signedIn" ? view.state.user : null;
  const requests = teamStore.pending.length + releaseRequests(teamStore.activities).length;
  const pill = teamPill(teamStore.statuses, teamStore.activities, requests);
  const nameOf = (person: OnlinePerson) => personName(person, t);
  const teamLabel = pillLabel(pill, t, nameOf);
  /** Faces only while all is well; anything that needs the person keeps the plain mark. */
  const faces = pill.kind === "connected" ? pill.online.slice(0, MAX_FACES) : [];
  const settingsTitle = `${t("settings.title")} (${formatShortcut(SHORTCUT_LABELS.openSettings, t)})`;
  const account = accountButtonText(view, t);

  const onAccountClick = () => {
    if (signedIn) props.onOpenAccount();
    else if (!props.teamOpen) props.onToggleTeam();
  };

  const themeSwitch = (
    <AppearanceQuickMenu
      appearance={props.appearance}
      setting={props.appearanceSetting}
      systemAppearance={props.systemAppearance}
      onChoose={props.onAppearance}
      onMore={props.onAppearanceSettings}
    />
  );

  const settings = (
    <button
      type="button"
      className="icon-button footer-settings"
      aria-label={t("settings.title")}
      title={settingsTitle}
      onClick={props.onOpenSettings}
    >
      <GearIcon />
    </button>
  );

  if (props.collapsed) {
    return (
      <div className="rail-footer">
        {signedIn && (
          <button
            type="button"
            className={`icon-button rail-team tone-${pill.tone}`}
            aria-label={teamLabel}
            aria-expanded={props.teamOpen}
            title={teamLabel}
            data-team-toggle=""
            onClick={props.onToggleTeam}
          >
            <TeamIcon />
            <span className="team-mark" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="rail-account"
          aria-label={account.label}
          title={account.title}
          onClick={onAccountClick}
        >
          <Avatar name="" text={meInitials(user)} src={avatar} size="small" />
        </button>
        {themeSwitch}
        {settings}
      </div>
    );
  }

  return (
    <div className="sidebar-footer">
      <button
        type="button"
        className="footer-account"
        aria-label={account.label}
        title={account.title}
        onClick={onAccountClick}
      >
        <Avatar name="" text={meInitials(user)} src={avatar} />
        <span className="footer-name">{account.text}</span>
      </button>
      {signedIn && (
        <button
          type="button"
          className={`team-pill tone-${pill.tone}`}
          aria-label={teamLabel}
          aria-expanded={props.teamOpen}
          title={teamLabel}
          data-team-toggle=""
          onClick={props.onToggleTeam}
        >
          {faces.length > 0 ? (
            // Who is online, as the same avatars the Team window shows; the label names them.
            <span className="team-pill-faces" aria-hidden="true">
              {faces.map((person) => (
                <PersonAvatar
                  key={person.member}
                  name={person.name}
                  presence="online"
                  size="mini"
                />
              ))}
            </span>
          ) : (
            <span className="team-mark" aria-hidden="true" />
          )}
          <span className="team-pill-text" aria-hidden="true">
            {pillText(pill, t)}
          </span>
        </button>
      )}
      {themeSwitch}
      {settings}
    </div>
  );
}
