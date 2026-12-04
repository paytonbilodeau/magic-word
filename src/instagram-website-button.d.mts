export function isDirectWebsiteUrl(value: unknown): value is string;
export function isWebsiteButtonText(text: unknown): text is string;
export function websiteButtonMessage(text: string, title: string, url: string): {
  attachment: { type: 'template'; payload: {
    template_type: 'button'; text: string; buttons: { type: 'web_url'; title: string; url: string }[];
  } };
};
export function resolveDirectWebsiteUrl(url: string, origin: string, latest: () => Promise<unknown>): Promise<string>;
