type LinkOpener = (url: string) => void;

const plainTab: LinkOpener = (url) => void chrome.tabs.create({ url });

let opener: LinkOpener = plainTab;

/** Sets where links open; the side panel sends them to the tab group of the workspace in view. Undefined goes back to a plain tab. */
export function setLinkOpener(next: LinkOpener | undefined): void {
  opener = next ?? plainTab;
}

/** Opens a web link: in the workspace in view when a view has said how, else in a tab of its own. */
export function openLink(url: string): void {
  opener(url);
}
