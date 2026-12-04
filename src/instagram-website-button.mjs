// A direct button passes the reviewed destination to Instagram without a tracking redirect.
export function isDirectWebsiteUrl(value) {
  if (typeof value !== 'string' || value.length > 2000 || !/^https:\/\//i.test(value) ||
      /[\s\\{}\u0000-\u001f\u007f]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
    return false;
  }
}

export function isWebsiteButtonText(text) {
  return typeof text === 'string' && text.trim().length > 0 && text.length <= 640 &&
    !/(?:https?:\/\/|\bwww\.|\{\{SKOOL_LINK\}\})/i.test(text);
}

export function websiteButtonMessage(text, title, url) {
  if (!isWebsiteButtonText(text) || typeof title !== 'string' || !title.trim() || title.length > 20)
    throw Error('A website button needs a short title and a message without a visible link.');
  if (!isDirectWebsiteUrl(url)) throw Error('The website button needs an HTTPS destination without credentials.');
  return {
    attachment: { type: 'template', payload: {
      template_type: 'button', text, buttons: [{ type: 'web_url', title, url }],
    } },
  };
}

// The owner's latest-video route is a selector. Give Instagram its verified watch URL at delivery time.
export async function resolveDirectWebsiteUrl(url, origin, latest) {
  if (url !== new URL('/youtube/latest', origin).href) return url;
  const video = await latest();
  if (typeof video?.id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(video.id) ||
      video.url !== 'https://www.youtube.com/watch?v=' + video.id || !/^UC[A-Za-z0-9_-]{22}$/.test(video.channel_id)) {
    throw Error('The configured latest YouTube video could not be verified.');
  }
  return video.url;
}
