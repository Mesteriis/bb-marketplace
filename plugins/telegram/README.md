# Makosh Telegram

Telegram follows BB’s appearance settings. Light and dark mode, the active
palette, and its interface font apply to the chat list, conversation, composer,
and Telegram dialogs. Chat wallpapers and media keep their own artwork.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/telegram) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace).

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install makosh-telegram@mesteriis
```

## Interface

The Telegram interface supports English and Russian. In BB’s Telegram plugin
settings, **Telegram interface language** offers **System**, **Русский**, and
**English**. System mode follows BB’s Russian shell or the first supported
device language, with English as the fallback. Telegram messages, chat names,
captions, file names, and links keep their original text.

On the desktop Telegram page, folders and chats use BB’s left sidebar. The
conversation stays in the center and **Chat details** uses BB’s right side
panel. Split and compact views keep navigation inside Telegram and open chat
details in a docked column on the right.
**Shared media** retracts chat details and opens the gallery in the center.
Going back resumes the conversation with the draft and reading position intact.

Open **Chat details → Actions** to translate the chat or select messages.
Use the message’s **…** button or right-click it for message actions, and use
**ⓘ** for its information. During multi-selection, the bottom bar shows the
count and available bulk actions. Open its **…** menu to copy text, export
attachments, or report the selection when available. Press **Esc** or use the
close button to return to the draft.

Right-click a whole album for album actions or a photo or video tile for that
item's actions. Chat rows, folders, and active controls offer their available
actions. The Telegram pane leaves empty space free of context menus. Forwarding
an item or selection opens a separate recipient dialog without moving the
conversation. Use Enter in **Find recipient** to search and Escape to close.

Select draft text to open formatting by the composer, or use **Aa** to open
it manually. **…** in that panel opens additional styles such as spoilers and
quotes. The paperclip opens attachments, Telegram draft actions, and the
available bot commands, mini apps, message effects and quick replies. Typing
**/** shows matching quick replies as you type.

A forwarded photo and video album from the same source can share a single
header and caption. The **…** menu on each tile still opens that item's
original post.

In **Settings → Business away message**, choose a quick reply and recipients.
Telegram can send it at any time, outside Business opening hours, or during a
custom period. You can require at least 10 minutes offline and disable the
auto-reply from the same settings.

In **Settings → Business bot**, find a compatible bot by username and review
its private-chat scope, exclusions, and permissions before connecting it.
The same section can disconnect the current bot. In a private chat’s details,
**Business bot access** can pause, resume or remove the bot for that chat.
When Telegram reports a pending Business bot connection from another device,
the settings show the requested access and available connection details.
Choose **Review pending connection** to confirm it or **Disconnect bot** to
remove it from your account.

Open **Settings → Telegram Business → Business chat links** to load your links
and see their view counts. Create or edit a link with an optional title and
prepared message, copy its URL to share it, or confirm deletion of an old link.
The prepared message can include formatting and links.
Follow a Business link from a message or paste it into chat search and choose
**Open Business chat**. In the destination, **Insert link draft** adds the
prepared message to the composer. If there is a Telegram draft, load it first
to keep its text and formatting. The combined draft is ready for manual review
and sending.

With Telegram Business, open **Settings → Business greeting** to choose a
quick reply, inactivity period, and eligible private chats. Telegram sends
the greeting automatically once the setting is saved.

With Telegram Business, open **Settings → Business hours** to select a time
zone and save weekly opening periods. Select the following day as the closing
day for overnight periods. To remove published hours, clear all periods and save.

With Telegram Business, open **Settings → Business address** to save an
address with or without map coordinates. Choose **Remove address** and save
to clear it from Telegram.

With Telegram Business, open **Settings → Business start page** to edit the
title and message shown before a conversation starts. Use **Choose greeting
sticker** to select one from an installed pack or **Remove greeting sticker**
to clear it. Save the start page to apply the change.

Open **Settings → Telegram Business → Load quick replies** to see your
existing shortcuts, message counts, and first-message text previews.
Select **Show messages** to read the shortcut in order. The view renders
formatted text and captions, opens photos, and plays supported media whose size Telegram knows. Static and animated stickers load when visible. Use **Download** to save available documents through BB.
If Telegram failed to add a message to an existing shortcut, **Retry adding
message** appears when Telegram reports that the message can be retried.
Open shortcuts briefly refresh pending messages automatically. Use **Refresh
message status** to check an upload that takes longer.
Captions appear above or below the media according to their position in Telegram.
Existing albums group consecutive items and keep the actions for each message.
An album with one caption shows it above or below the whole album.
Shared contacts show their name and phone number. Locations and venues show
coordinates and any available venue name and address. Other attachments are
identified by type.
Click a photo to enlarge it. Photo spoilers require a click to reveal.
Choose **Edit message** to change text and formatting on a supported,
editable shortcut message.
Use **Edit photo caption** on a photo or **Edit caption** on a supported
document, video, GIF, audio file or voice note to change its caption while
keeping the same attachment.
For photos, videos and GIFs, the caption editor also lets you change its position
and turn the media spoiler on or off.
If Telegram changes the message while you edit it, copy your draft from the
editor before reloading the current shortcut.
Use **Delete message** to remove an individual message. Removing the last
message removes its shortcut in Telegram.
Use **Rename** to change an existing shortcut name. If the shortcut changed
in Telegram, refresh the list and review its current name before saving.
Choose **Shortcut document** to attach a file to a new or existing shortcut.
Use **Choose shortcut sticker** to add a sticker from an installed pack.
Choose **Upload as video** for MP4 or MOV, **Upload as audio** for MP3 or AAC in M4A, **Upload as GIF** for a GIF animation, or **Upload as voice message** for mono Ogg Opus.
Choose **Upload as video note** for an MP4 or WebM clip up to 8 MiB. BB uses
FFmpeg to crop it to a square and limit it to 60 seconds.
Files use BB's streamed upload and the Telegram account's attachment limit.
Use **New quick reply** to create a shortcut with its first text message, or
**Add message** to append text to an existing shortcut. Refresh the list if
Telegram is still processing the update.
Select text and choose **Format message** to add formatting or a link to a
shortcut message or attachment caption before saving.
Choose **Shortcut photo or album** to add one photo or an album of two to ten
photos and MP4 or MOV videos. Videos in an album upload in chunks. Use
**Move up**, **Move down**, or **Remove** to review the album before saving.
The album can have a caption.
For a photo, video, GIF or album, you can hide the media behind spoilers and place the caption above it.
Choose **Add contact card** to save a phone contact as a shortcut message.
Choose **Add location** to save a static point by latitude and longitude.
Fill in both the place name and address to save a venue card.
Use **Delete** in settings to review the shortcut and its message count
before confirming removal.
Use **Move up** or **Move down** to save the shortcut order in Telegram.
In group or channel **Chat details → Welcome messages**, eligible
administrators can load the list and add or edit text greetings using the
formatting controls and links. Editing is available when BB can preserve the
existing formatting. Select an optional photo to create a photo greeting with
or without a caption. Existing supported photos open in the photo viewer.
When editing a photo greeting, you can update the caption or replace the
photo. The section also lets you add and edit a contact card, a coordinate
pin, or a named place with an address. Cards with linked contact or venue
data are available for review. Choose a sticker from an installed set and
save to add or replace a sticker greeting. WebP, TGS and WebM artwork loads
when the greeting is visible. **Add welcome GIF** opens the saved GIF
collection. A GIF greeting can be replaced or its caption edited. Use the
player for supported GIF, audio, voice and video greetings. You can edit
captions on supported documents, audio, videos and voice notes while keeping
the existing files. **Add welcome attachment** streams documents, videos,
audio, GIFs, voice notes and video notes from local files. Eligible existing
attachments can be replaced with the same media type. BB shows local transfer
progress and accepts cancellation until dispatch to TDLib. Use **Download**
to save a document. **Add formatted welcome** opens the block editor for
paragraphs, headings, quotes, code, lists and tables on eligible accounts.
New greetings can include photo, video and file blocks in the same message.
Existing structured greetings can be edited when BB can preserve every block.
The editor can update text, move or remove blocks, add media, and replace
supported photos, videos and documents with files of the same type. Supported
embedded captions can be edited or cleared, including during file replacement.
Caption edits retain credit and spoiler settings. Embedded photos, playable
media and documents in existing greetings can be viewed or downloaded.
Select an individual greeting and confirm to delete it.

With Telegram Business, open **Quick replies** next to the composer in a
private chat and select **Send** for a shortcut. Telegram sends the messages
in that shortcut to the open chat.
Type **/** or the beginning of a shortcut name in an eligible private chat
to filter the list. **Arrow Down** or **Enter** in the input focuses the first
match. Activate a shortcut to send it, or press **Escape** to close the list
and keep the draft.
Select **Edit /shortcut** to open its messages in Telegram Business settings.
The chat draft stays in the composer when you return.
BB checks the shortcut name, message count and displayed preview again before sending.
If part of the shortcut is still pending or has failed to upload, BB asks you
to check the shortcut in Telegram settings before sending.
If BB cannot confirm that Telegram accepted the entire shortcut, check the chat
before retrying.
In Telegram settings, use **Quick replies → Add poll** while creating or
adding to a shortcut. Save an anonymous text poll or quiz, then open the
shortcut's messages to review its question and answers.

Open **Gifts** in a personal or channel profile to browse gifts visible there.
Artwork appears when available. TGS gift animations play while visible and respect the reduced-motion setting. Choose a collection to filter the list. Collectible gifts link to their
Telegram page. Expand **Collectible details** to see attributes, rarity and
minted supply when available. Collectible links in conversations and Instant View open the gift card inside BB. In Saved Messages, use **Gifts** in the chat details to create
a collection or rename, reorder, or delete one in your own profile.
Use **Edit gift collections** on a gift to add or remove it from a collection.
Channel owners and administrators with posting rights can manage their channel’s collections.
**Browse gift catalog** shows Telegram’s gift prices, limited quantities and resale summaries. Resale listings can be filtered by model, symbol and backdrop.
Use **Check availability** to refresh a price and check known recipient and catalog restrictions.
**Review gift send** shows the recipient, message, sender visibility and total
Stars cost. Your name and message are visible only to the recipient by default.
On a profile you manage, use **Hide from profile** to remove a received gift
from public view. Enable **Include hidden gifts** to find it and show it again.
Use **Pin gift** or **Unpin gift** on a visible collectible to change which
gifts appear at the top of the profile.
If you have posting rights in a channel, **Notify me about new gifts**
controls whether Telegram sends you notifications for that channel's gifts.
**Review conversion to Stars** shows the current amount for an eligible gift.
Confirming the conversion permanently removes the gift.
**Review gift upgrade** shows the current Stars cost or prepayment and any
example models Telegram returns. You can choose whether to keep the original
sender, recipient and message before confirming the upgrade.
**Review gift transfer** lets you find a person or channel and confirm the
current Stars fee for a transferable collectible.
**Review removal of gift details** shows the fee and asks for confirmation
before permanently removing the original sender, recipient and message.
**Manage gift resale** lists an eligible personal collectible in Stars or
Gram, changes its price, or takes it off sale after review.
Under **Settings → Profile → Receiving gifts**, choose whether to always show
the gift button. Telegram Premium accounts can also choose which gift types to accept.
If the gift supports an upgrade, you can prepay it for the recipient.
Use **Browse resale listings** to browse collectible offers, sort them, or filter to Stars.
Choose a payment currency and confirm the recipient and exact resale price before buying.
**View auction** shows the current round, minimum bid, and auction results.
For an eligible personal recipient, enter a Stars bid and confirm the amount and recipient.
A changed quote requires a new confirmation. Check Stars activity if Telegram did not confirm delivery.

Main and named Telegram Mini App links can open after confirmation inside BB, including native Telegram deep links.
Mini Apps can store up to ten secure values per bot in macOS Keychain.
Secure values are isolated by BB profile and Telegram account as well as bot.
They remain available across BB restarts. If Keychain is locked or unavailable,
the Mini App receives a storage error.

When opening a Mini App in a compatible secure BB browser, select **Allow camera**
or **Allow microphone** to enable the device. BB remembers the choice in this browser
for the current Telegram account, the app entry point, and the approved origin.
The **Camera and microphone** button in the Mini App header changes the selection
and reloads the frame. BB asks again if the launch origin changes. Telegram's
installation, terms and write-access prompts retain their own confirmation.
The browser may also prompt for permission.


In a bot chat, the grid icon in the header opens the bot’s configured menu app, or its main app if it has no menu app. A bot profile with a main app also offers **Open bot app**. When the main app opened from the bot chat or profile requires origin-checked events, BB runs it in an isolated frame on browsers with credentialless iframe support.
A Mini App starts in a modal centered over the full BB page with a blurred backdrop.
Use **Open Mini App in split view** in the title bar to keep the conversation and app visible at the same time. Telegram reserves a pane on the right, or below the conversation when its panel is narrow. Switching between the modal and split keeps the current Mini App session and page. Agent access opens as a bottom sheet when the Mini App pane is narrow.
Use **WebApp event console** in the window menu to inspect Telegram bridge events for the current app. The console logs event names and frame lifecycle locally. For JavaScript logs and execution, select the app frame by origin in the browser’s DevTools console.
Choose **Agent access** in the window header and select a BB thread to share the app's visible controls for the current session. Navigation access additionally lets that thread use the Mini App's Telegram Back control when the app exposes it. The activity log shows access changes, tool inspections, and whether BB sent the Back event. The tool does not read the third-party page or click arbitrary buttons. Access expires when the app stops checking in and can be revoked immediately from the panel.

Mini App buttons and bot menu entries in private chats open with consent.
For reply-keyboard Mini Apps, review the requested data before returning it to the bot.
The **Attachment Mini Apps** button in the composer lists installed apps that Telegram allows in the current chat or forum topic. The launch dialog identifies where the app can return a message.
An attachment Mini App link for the current chat opens a destination review. If installation is needed, the review requests acceptance of the Mini App terms and shows any messaging permission the bot requests.
Links that ask you to choose a chat offer recent eligible chats and search before the destination review.
Links with a fixed Telegram username or phone number show the resolved chat in the same launch review.
**Mini Apps** in the Telegram sidebar lists installed side-menu apps. BB can open them independently of the active conversation.
Use **Manage installed apps** there to review apps installed in either Telegram menu and confirm removal.
The isolated frame supports viewport, theme, closing confirmation, and main, secondary and back button events.
Mini Apps can show popups, expand the window and request full screen. Entering full screen requires a user action.
On browsers with the corresponding hardware APIs, a focused Mini App can
hide its on-screen keyboard and give haptic feedback during an interaction.
A Mini App can lock the current orientation in its own full-screen window.
Use **Minimize Mini App** to return to the chat while keeping the app open.
When multiple apps are minimized, **Minimized Mini Apps** opens a compact
list of their windows. Press **Escape** to dismiss the list.
Open the same Telegram Mini App link again to resume its existing window.
Links with different start parameters or window modes open separately.
Selecting a minimized app from the same bot menu, bot profile or Telegram
sidebar also resumes its window. A changed bot menu opens a separate review.
Use **Reload Mini App** to load its launch page again in the isolated frame
while keeping the current Telegram session. Reload becomes available after
pending requests finish. BB asks before reloading if the app requested
protection for unsaved changes.
In full screen, the app fills the space between the header and any visible controls. An exit request cancels entry while the browser is still switching to full screen.
When a Mini App asks to scan a QR code, **Use camera** opens the camera in BB.
BB decodes frames locally, including in browsers without a built-in QR
detector, and sends the recognized text to the requesting app. Closing the
scanner stops the camera. Use **Scan QR from image** to read a PNG, JPEG or
WebP locally without opening the camera. The app receives the QR text.
When a Mini App asks to let its bot message you, BB shows a confirmation before granting new access.
For file download requests, BB checks the request with Telegram and shows the
bot, filename, and source host. **Download file** passes the URL to the browser,
which handles the response from the remote server. On supported browsers,
**Save file as…** proposes the filename supplied by the bot and streams the
response into the file you choose. If the server blocks direct access,
**Download file** remains available.
An open Mini App can invoke its own bot's custom Telegram methods through BB.
When a Mini App offers a prepared message, BB shows the result metadata
available from Telegram, such as a link, address, thumbnail, or file
information. Choose a chat or an open forum topic, then confirm the send.
When a Mini App requests a group, forum or channel, you can create one from the
request. If the bot requires a public chat, choose its public username. When
a username is taken during creation, retry with a different username on the
same chat. BB verifies the new chat against the request and shows it in the
selection. Choose **Confirm sharing** to send the selection to the bot.
Mini App buttons support custom emoji icons and respect reduced-motion
preferences for the shine effect.
Mini Apps receive Telegram's desktop fallback statuses for motion sensors, biometric authentication and home-screen shortcuts.
When it requests your phone number, BB names the bot. **Share phone number** sends your own contact card to that bot in Telegram.
Mini App links are reviewed before opening. For a public Mini App or the
main app from a bot’s public profile, use **Open Mini App in Telegram** to
continue in the system Telegram app when device access is needed. Apps can show a **Mini App settings** button and set colors for their header, frame background, bottom bar and action buttons. Supported Telegram links can open inside BB. A Mini App can request a fresh
sticker pack from Telegram when you approve opening the pack link. Apps that require
their own origin or other Telegram Web App capabilities may need to open in Telegram.

A public Telegram link with the `profile` parameter opens the contact or chat
profile. Open it in a message or paste it into All Chats and select the result.
An ordinary temporary Telegram contact link opens the contact profile from a
message. In All Chats, paste the link and select **Open temporary profile**.
A link that Telegram has expired appears as unavailable.
In Telegram settings, open **Profile** and select **Generate temporary profile
link** to copy a link to your own profile or display its QR code. BB shows the
expiry time and removes the copy and QR controls when the link expires.
A public link with `text` offers the prepared text in that chat. Use **Insert
link draft** to add it to the composer and preserve any existing draft.

Open a Telegram **Share** link in a message or paste it into All Chats. Choose a
conversation from All Chats or use **Recipient folder** to browse a folder.
Use **Insert shared link** to append the URL and optional text
to its composer. If the conversation has a Telegram draft, load that draft first
to keep its text. Use the composer’s send button to send the finished draft.
For a forum, open **Topics** and select the destination topic before inserting.

Confirmed text sent from the composer animates into its bubble at the
current end of a chat, forum topic or channel discussion. BB respects the
system Reduce Motion setting and keeps the current history position.

Use **Instant View** below an eligible Telegram link preview to open the article
in BB. The article stays open if the conversation changes, its preview leaves
the timeline, or resizing the window switches between panel layouts.
The reader preserves article subtitles and section heading levels and shows
authors, publication dates, and attributed or expandable quotes. Nested
quotes and code retain their structure and code keeps its language label
and copy control. The reader also supports dividers, inline and displayed
formulas, inline formatting, and web links. Bank-card, TON-address and
bot-command labels retain their formatting in web articles. In formatted
Telegram messages, selecting a bot command sends it in the source chat and
topic. A command hidden by a spoiler appears after the spoiler is revealed.
Selecting a bank card in a formatted message shows a copy action and
requests issuer information from Telegram. Available issuer links open in
the browser. Selecting a valid TON address in a formatted message
opens Telegram Wallet in the system Telegram app with the recipient filled
in. Enter the amount and confirm the transfer there.
Links to content inside a collapsed section open that section. Links to anchors
at the end of a section or article scroll to that position. Footnote links
also open the referenced passage inside the reader. Use **Back to previous
section** to return to the link and resume reading. Inline article images
support JPEG, PNG, GIF and WebP. Open an unspoiled article photo, including
a gallery item, and select **Save photo** or press **⌘/Ctrl+S** to download
the largest supported Telegram file for that image. Video and GIF preview frames reserve space
at the aspect ratio supplied by Telegram. Music in articles and their galleries shows the
track title, performer and available cover. Playback publishes the title and
performer to the system media controls when supported. **Copy table** uses tabs between columns,
keeps empty positions for merged or invisible cells, and conceals spoilers.
Lists in Instant View and formatted messages preserve each item's supplied
numbering, label or checkbox, including lists with mixed markers.
Article buttons support web and Telegram links, opening a Telegram user profile,
and copying text after a click. Unsupported inline actions retain their labels
without an active control.
Related articles supplied by Telegram show available cover thumbnails and open in Instant View when available. Supported Telegram deep links in article text, link buttons and photo destinations open in BB. Select a linked photo to follow its destination, or use **Enlarge Telegram photo** to inspect the image.
On a public channel or group card in an article, use **Review join** to
see the current chat name and whether it requires approval. Confirm
membership or send the request while keeping the article open.
Use the photo viewer's arrows to move between photos in a collage or slideshow. Repeated photos keep their own positions and captions.
Galleries, nested lists and quotes can contain more than 20 blocks. They share the reader's
200-block limit with the rest of the article. Links to the end of a slideshow select its final slide.

In the chat photo viewer, swipe horizontally at fit size to move between
loaded photos. Pinch on a touchscreen or use a trackpad pinch to zoom in and
out. Drag a zoomed photo with one finger to pan it.
For a photo you can save, choose **Prepare photo to drag** and drag
**Drag photo out** to a file drop target in a compatible browser. BB prepares
an expiring one-use download for the selected photo. **Save photo** is also
available from the same viewer.
For chat photos that can be saved, **Recognize text** uses Vision on the Mac
running the BB server. Select the result or use **Copy recognized text**.
Click a highlighted line on the photo to select that line in the text field.
This feature requires Swift from Xcode or the Apple Command Line Tools.
If Telegram returns an excerpt, **Retry full article** requests the full version while keeping the excerpt open.
When the full article adds content above your reading position, BB keeps the
same visible paragraph or other matching text block in view.
Each article retries independently. If you follow another Instant View link
while a request is pending, its result is available when you go back.
When Telegram provides a feedback link, **Give Instant View feedback** opens the bot's review flow.
When Telegram includes revisions, **Show changes** displays before and after excerpts with spoilers concealed.

In a Telegram game message, select its play button, then choose **Play game from** the host shown by BB. The game opens in an isolated viewer, which also offers **Open game in browser**.
Game messages can show a cover, a playable animation and the formatted score text supplied by the bot. Select a score notice in chat history to open the game message it references.
In the game viewer, select **Share game** or use the game's share control to open BB's forwarding review. Choose a Telegram chat and, for a forum, a topic before selecting **Forward**.
Paste a Telegram game link into **All chats**, or open it from a message, to view the game and its bot. Choose a private chat, group or forum topic and select **Send game** to put the playable game into that conversation.
Public chat and channel links in article cards open the conversation in BB.
Maps in articles, including collages and slideshows, show a preview on request and can open in OpenStreetMap.
Embedded posts show their author, date, content, caption and source when available.
External embeds show available poster images and captions and link to the source.
After you load an external embed, BB adjusts its frame height when the page reports a new size.
Use **Show embedded preview** to read the supplied HTML as static content,
including when the embed also offers a link to load the external page.
Article chat cards and embedded posts load available avatars when visible.
Use **Download** on an article attachment to save it through BB.
If Telegram has yet to report the exact size of a video or audio clip,
open the player to check the size. When playback requires a complete
download to determine the size, BB supports files up to 32 MiB. Clips with
an exact size use the usual streaming path.
Article players show the duration supplied by Telegram. Voice notes with a
waveform show the same seek control as voice notes in chats.
With focus in a player that can download its original, **⌘S** or **Ctrl+S**
saves the original. This also works for playable attachments in chats.
Article buttons can open links or copy text on request.
Use **Back to article** to return to your prior reading position or
**Open original** to open the current page in the browser.
Use **Share article** to choose a chat or forum topic, then **Insert shared
link** to add the current article's URL to the destination draft.
Use **Zoom** or **Cmd/Ctrl +**, **Cmd/Ctrl -**, and **Cmd/Ctrl 0** to resize
the article, reset to 100%, and keep your place as the content reflows.
Visible article photos load a sharper version when their on-screen size
exceeds the preview resolution.
Links to supported sections move within the open article. Nested lists retain
their numbering and checkbox states. Wide tables scroll
horizontally. Cover photos, collages, and slideshows load as they come into view.
Use the previous and next controls or arrow keys on those controls to navigate an article slideshow.
The article shows photo captions and credits. Click a photo to enlarge it and reveal spoilers
manually. **Open original** opens the full web page.
Captions and credits remain visible when an article or gallery file is unavailable.
Unavailable photos retain their link destination, and unavailable maps retain their captions.
If streamed media fails to open, use **Retry playback** from the article.
MP4 and WebM videos with a known size stream on request and support seeking
in the article, collages, and slideshows.
Video and GIF previews supplied by Telegram load when visible. Reveal a spoiler
to show its preview and playback control.
MP4 animations loop after opening. GIFs play in the reader and use the
media playback size limit.
Standalone audio and voice notes with a supported MIME type and a known
size open in the same player on request. FLAC also plays in article galleries
and in profile music when Telegram reports its size.

In chat history, supported audio files, including FLAC, stream on request
when Telegram reports their exact size. The player can seek without first
downloading the whole file.
If playback fails, **Retry playback** reloads that attachment and restores
the position when the player had already read the media duration.
Use **Download** beside unspoiled videos, GIFs, audio, and voice notes to save
their original files, including in collages and slideshows.

Select **Unread** above the chat list to show chats with unread messages or a manual unread mark in the current folder, archive, or main list.
Use **Mark all chats as read** to update the entire selected list, including unread forum topics and chats on later pages.

Voice calls, video calls, and publishing new stories are out of scope. Use **Stories** in the Telegram sidebar to browse active and archived stories and view photos or videos. BB reports a view after the media loads. Video stories with a known size support streaming and seeking. Story captions retain supported text formatting, links and custom emoji. Reposts show attribution and let you open the original when Telegram supplies a public story reference. Story link areas open the marked destination after you select them. Location and venue areas open the posted coordinates in OpenStreetMap. Select a linked post or collectible gift area to open its destination in BB. If a story fails to open, use **Retry story** to request its media again. Open story lists remove stories when Telegram reports their deletion. Open **Chat details → Show profile stories** to browse stories published on a user or channel profile, including pinned stories. Use **Show story albums** in chat details to browse albums on a user or channel profile. Open a Telegram story album link from a conversation or paste it into **All chats** to open the album directly. Use **Copy Telegram story album link** for an album on a profile with a verified public username. In **Saved → Chat details → Show my story archive**, browse your expired stories and keep eligible stories visible on your profile. If Telegram allows you to manage a story, use **Keep on profile**, **Remove from profile**, or **Delete story**, then confirm the change. Use **Story audience** to change who can see an eligible personal story with a standard audience. Use **Edit story caption** to change a plain-text caption on an eligible story. Choose or remove an emoji reaction in the viewer. Select a suggested reaction on the story to apply or remove it. Supported custom emoji and their counts appear on the story. Weather stickers show the temperature saved with the story in Celsius. When a story includes a supported music file, open the audio player below the story to listen to it. Use **Report story** to select a reason and confirm the report before submitting it to Telegram. Use **Reply to story** to send a text reply to the author when Telegram allows it. Select a shared story or its reply reference in a conversation to open the story. Use **Copy Telegram story link** on an eligible public story. Open a story link directly from a conversation, or paste it into **All chats** and select the result. BB accepts both web and `tg://` story links. When Telegram grants access to a story’s activity, use **Show story activity** to browse viewers, reactions, forwards, and reposts. The viewer also shows available interaction counts. Use **Archive** or **Restore** beside an eligible author to move their active stories between lists.

In **Active** or **Archived**, use **Left/Right** or the viewer buttons to
move through stories across authors. Forward navigation opens the first
unread story of the next author when available. At the end of the loaded
feed, **Load more stories** adds authors while keeping the current story
open. **Back to stories** returns focus to the author you were viewing.
While the feed is open it refreshes as Telegram reports new stories,
read-state changes, and moves between **Active** and **Archived**.
Open **More story reactions** for the reactions Telegram offers to your
account, including eligible Premium custom emoji. Selecting the active
reaction removes it. In **Show story activity**, sort personal-story
activity by date, reactions, or forwards, search for viewers, or show only
contacts. For channel and group stories, choose date or forwards first.
In **Chat details**, open **Profile stories** to pin a published story to
the top, unpin it, or move pinned stories. In **Story albums**, use
**Move up** or **Move down** for an album or a loaded story in that album.
These controls appear for your profile or when you have rights to edit
the chat's stories.
Use **New story album** to create an album with published or archived
stories. Open an album to rename it, add stories, or remove a story from
the album. **Delete story album** asks for confirmation and leaves its
stories in Telegram. If the selected additions exceed Telegram's album
limit, BB shows an error and keeps the selection.
Use **Stealth mode** in Stories to review and enable Telegram's Premium
privacy mode. The panel shows the current active period and when Telegram
will allow activation again. BB displays it as active after Telegram
reports the deadline.

Open the player in a
conversation to listen to voice messages or stream supported MP4 and WebM
videos with seeking. With focus on an ordinary video or video note, use the
Left and Right arrows to seek by five seconds. Select a Telegram timestamp in a
video caption or a message with a playable link preview to open the associated
video at that position. In the player, choose a timestamp from **Video chapters**
or use **Alt+Left** and **Alt+Right** with focus on the video. When a timestamp
in a reply points to media in the original message, select it to open the
original at that position. Reveal the original video's spoiler to open its player.
For a linked message in a forum, **Open containing topic** opens that topic's history when Telegram returns its details.
Video streaming uses partial TDLib downloads for media with a known file size.
In chat history, visible videos, GIFs, and video notes show a static thumbnail
when Telegram provides a small preview. Video note previews are round. The
player shows the duration of supported media when Telegram provides it. Open
the player to load the video or animation.
Audio and images opened through the standard media player retain the 32 MiB limit.
When Telegram provides a waveform for a voice or video note, select a point
on it to seek. With focus on the waveform, the arrow keys move the playback position.
An unplayed note has a dot beside the player. BB reports playback of an
incoming note when it actually starts and updates the dot after confirmation
from Telegram.
On hosts with Media Session, system Play, Pause and Stop controls work on the current Telegram player. Previous and Next follow the available voice-note, video-note or audio playlist. Closing the player releases its controls.
Choose the effect button on a message to replay its Telegram effect. BB plays the animation once. When reduced motion is enabled, the button shows the effect emoji.
When unread incoming effects become visible in the active conversation, BB automatically plays the newest visible one once. Reduced motion turns off automatic playback.
For text in an eligible private chat, choose the sparkle button by the composer and select an effect before sending. BB shows Premium effects according to the account's eligibility and keeps the draft and selection if the send fails.

When a voice or video note finishes, BB continues to the next available note
already loaded in the same chat or forum topic. Pause or close the player to stop.

In chats and forum topics, open the paperclip and choose **Choose files**, or
drop files on the conversation. BB identifies supported photos and videos,
prepares compatible selections as an album, and keeps other uploads as files.
Use **Send original as file** in the preview to keep the original bytes for a
single photo or video. **All actions** opens the dedicated pickers and further
options available for that chat.

Use **Voice** to record up to two minutes or choose an Ogg Opus, WebM, or
M4A/MP4 voice file, then select **Send voice note**. WebM and M4A/MP4 voice
recordings require Homebrew FFmpeg on the BB server. When FFmpeg is available,
BB includes a waveform for outgoing voice notes up to two minutes, including
voice attachments in quick replies. **Stickers** offers recent
and favorite stickers, browses and reorders installed sticker packs, and searches public stickers by word or emoji. In **Manage sticker packs → My packs**, rename packs you own and reorder their stickers, including in uninstalled packs. **Edit sticker emoji** changes the emoji associated with the selected sticker in an eligible pack. Select a sticker and confirm **Remove sticker from pack** to remove it for everyone. **Delete entire pack** permanently deletes the pack and its stickers for everyone after a separate confirmation that shows the title and Telegram name. From a shareable sticker message, choose **Add to my sticker pack**, select an eligible pack and confirm. BB checks whether the sticker is already present. Choose **New sticker pack** in the same picker to create a pack with this sticker, a title and an available Telegram short name. **GIFs** offers saved animations and searches Telegram’s configured GIF bot. Both pickers provide a separate
send button. Use the media picker in chats and forum topics to send stickers, GIFs, voice notes, video notes and media albums, including as replies. **Video note** records a clip with the camera or opens an MP4 or WebM file up to 8 MiB. Received video notes open in a round player with play, seek and speed controls. Use **Translate** below eligible message text or media captions to translate into the interface language selected in Telegram settings. BB displays the translation from Telegram alongside the original. Use the small language selector beside **Translate** to change the target for that message. Use **Translate chat** to translate eligible visible messages as you scroll. Chat translation starts with the interface language and remembers a target chosen for that chat. Return to the original view with **Show original messages**. The selected language stays with each chat while the current Telegram panel and account are open. Shared contact cards show the name and phone number in the conversation. If Telegram supplies an account for the contact, use **Open contact chat** to open their conversation. To share a card, choose **Contact card** in the media picker, enter the name and phone number, and review the preview before sending. Location messages show coordinates and, for places, the name and address reported by Telegram. Use **Show map preview** to load an eligible location’s map from Telegram, or **Open map** to view it on OpenStreetMap. Live locations show when sharing ends. Choose **Location** in the media picker and enter latitude and longitude to send a fixed point in a chat or forum topic. The player offers playback speed for ordinary audio and video as well as voice and video notes. Use **Picture-in-picture** on an ordinary video to open a floating player when the BB host supports it. Closing the message player also closes its floating window. BB remembers recent playback positions when you close the player or switch chats. It also remembers the last selected speed separately for voice notes, video notes, ordinary audio, and ordinary video. These preferences last while the Telegram panel stays open. Starting another player with sound pauses the previous one. Muted GIF loops keep playing. With focus on an ordinary audio or video player, including voice and video notes, use **Space** to play or pause and **Left/Right** to seek by five seconds. Use **Transcribe locally** on a voice or video note to run MLX Whisper on this Mac. Agents can receive that text in chats you have allowed them to read. BB uses Homebrew FFmpeg on the server to crop the video to a square and limits it to 60 seconds. Open **Media delivery options** to send without sound or choose a future send time. In **Send options**, select **Preview scheduled media** under a queued message to inspect the attachment. Scheduled albums appear as one card with a preview of their items. **Send album now** releases all photos in the selected album. The queue reloads after sending or rescheduling an album. **Cancel scheduled album** cancels all its items together. On eligible messages, use **Sticker favorites** or **Saved GIFs collection** to add or remove that item from the Telegram collection. The same actions are available in search results, message context and channel comments. On a sticker from a regular pack, use **Open sticker pack** to preview its stickers, copy the pack link, or install the pack. Paste a Telegram sticker-pack link into **All chats** to open the same preview directly. Use **Clear recent stickers** to clear the account’s history of recently sent stickers while keeping favorites and installed packs. In the sticker picker, open **Discover sticker packs** to browse trending packs, search by name, and preview or install a pack. In the sticker picker, open **Manage sticker packs** to archive installed regular packs, restore archived packs, or remove packs that Telegram allows you to uninstall. WebP and TGS stickers can show an available static thumbnail.
**Media album** sends 2–10 photos or MP4/MOV videos as one Telegram album, including mixed albums. Where videos cannot be posted, **Photo album** accepts photos. Use the album options to hide media under spoilers or place the caption above the group. Add or remove photos before sending, and use the arrows next to each photo to change the send order. Albums are grouped in conversation and topic history. Open an album photo and use the arrows to browse that album. From a standalone photo or the shared-media gallery, you can browse other loaded photos in the current view. The viewer keeps the selected photo’s formatted caption with the image. Photo spoilers stay covered until you reveal them. **Retry photo** retries a failed photo in the viewer. If a larger version fails, the available preview stays visible. Choose **Go to photo message** to close the viewer and focus the selected photo’s message in the conversation or topic. From a shared-media gallery, it opens the surrounding messages. Use **Forward album** beneath the group to forward all its items together. In the forwarding form, **Hide sender name** sends a copy where Telegram permits it. Select **Remove media caption** to omit the caption from that copy. **Forward delivery options** schedules the forward or sends it without sound. **Open original post** on a forwarded channel post opens its source when Telegram allows access. **Back to forwarded message** returns to the exact copy. A shared caption appears above or below the entire group. In the photo viewer, use the arrow buttons or Left and Right keys to move between photos. **Chat details → Shared media** opens the photo and video grid, with a **List** view for message details. The grid viewer can move between loaded photos.

Use **Manage sticker packs → My packs → New pack from file** to create a regular pack from a PNG, WebP or JPEG file up to 16 MiB, or from a Telegram TGS animation up to 64 KiB. BB previews a static WebP sticker with transparency preserved and its longer side resized to 512 pixels. For TGS, BB validates the animation, including the 512×512 canvas, 60 fps and a duration of up to three seconds, before showing a preview. Enter a pack title, a Telegram short name and associated emoji before creating the pack. For an existing regular pack you own, open its editor and choose **Add sticker from file**, or select a sticker and choose **Replace sticker from file**. The replacement review shows the pack, sticker and position. It prefills the sticker’s associated emoji when Telegram provides them.

The sticker file picker also accepts VP9 WebM video stickers up to 256 KiB, three seconds and 30 fps, without an audio track. The longer side must be 512 pixels. Validation uses FFprobe from Homebrew on the BB server. BB previews the prepared video and uploads the original file.

In an owned regular sticker pack, **Cover image** prepares a 100×100 WebP from a local image. Review it before choosing **Save pack cover**. In an owned custom emoji pack, select an emoji and choose **Use selected emoji as cover**. **Reset pack cover** restores the default in either editor.

Telegram vector stickers (TGS) play in the conversation when visible. BB shows the thumbnail while loading or if playback fails. The system reduced-motion preference keeps the sticker still.
Use **Document album** to select 2–10 original files in a chat or forum
topic. Dropping several files that include a document also opens this
review when the chat allows documents. Reorder the files, add an optional
caption, and choose **Send document album** or schedule it for later.
Drop a folder into the conversation, or open **Attach ZIP archive** and
choose or drop a folder or several files in that panel. **Prepare ZIP**
preserves relative paths and adds the result as one document. Review the
ZIP and any caption before sending or scheduling it. Dropping a folder
also preserves empty subfolders. The composer keeps your caption and
pauses sending while it prepares the archive.
To inspect a scheduled album, open **Preview scheduled album** from **Send
options**. In chats and topics that only allow files, the queue opens from
**Scheduled messages**. The queue and album preview retain caption formatting and custom emoji. Use **Download** for an individual file or **Save
scheduled album attachments** to save the available files in one TAR.
**Chat details** shows shared-content totals when Telegram provides them. Open a category and switch directly between photos and videos, documents, links, audio, and voice and video notes.

In **Shared media → Audio**, open a track to play it in the audio viewer.
Use the timeline, the arrow keys, or the 10-second controls to seek.
**Space** plays or pauses, and **Escape** returns to the list while playback
continues. The viewer uses the recording's waveform for supported files up to
8 MiB and 5 minutes. Streaming and other tracks use the standard seek bar.
Open **Track details** for the source message and available Telegram actions.

In **Shared media → Voice and video messages**, play notes directly in the
chronological list. Open note details to transcribe speech on this Mac.
Select a timestamp in the transcript to seek in the same player. Closing the
details panel leaves playback running in the list.
In Grid or List, open a shared photo and use the arrows to browse the
loaded photos. **Load more photos** extends the current results while
keeping the selected photo in view. **Go to photo message** opens the
selected photo in context. **Back to results** restores the original
result and scroll position.
Use **Select messages** and **Save attachments** in a chat, forum topic, or shared-content list to download the selected files together as a TAR. The archive includes an index of saved and unavailable files.
Use **Add to downloads** to queue one attachment or **Select messages → Queue attachments** to queue multiple eligible files. If some files fail to queue, the action remains available for those files. **Downloads** in the Telegram sidebar opens the queue and shows a count of unfinished or recently completed files. The queue shows progress and lets you pause, resume, remove, or save a completed item. Removing a queue entry keeps its cached file.
Search the queue by filename or use **Go to message** to open the original message in its chat or topic. With the search cleared, you can pause or resume the entire queue.
**Clear completed downloads** removes finished records from the queue. Active
and paused transfers and cached files are preserved.
The sidebar shows transfer progress when TDLib provides a byte total.
Visible queue rows load a small preview when Telegram supplies one. Other
items show a file icon.
Custom emoji in messages and captions use their Telegram artwork when available and keep the original emoji as a fallback. The reaction picker also shows custom emoji that Telegram makes available for the message and the current account.
When Telegram shares reaction identities, **Who reacted** opens a dialog
with participants, reaction counts and filters. Right-click a reaction or
press **Shift+F10** on it to open the dialog with that reaction selected.
Participant rows show an avatar and, when Telegram supplies it, the time
the reaction was added.
Select the participant’s name to open their profile or the reacting
channel’s details. If the reaction is no longer available on the reviewed
page, BB keeps the dialog open.
In **Chat details → Chat reactions**, members with permission to change chat info can allow all reactions, select allowed emoji, turn reactions off, or adjust the maximum per message. Telegram applies channel boost limits to custom emoji selections.
Use **Set quick reaction** in the reaction picker to choose the Telegram account's default reaction. The quick-reaction button applies or removes it on a message.

Select **Transcribe locally** on a voice or round video message to run MLX Whisper on the
Mac running BB. This uses cached `mlx-whisper` via `uv` and the local
`mlx-community/whisper-large-v3-turbo` model. It runs offline and the transcript
cache lasts for the connected session. If cleanup is in progress, BB waits
before fetching the note. Cleanup can run again after BB copies the audio
or video from the cache while the local model works. Use **Cancel
transcription** to stop the request, including while waiting to download.
Leaving the chat also cancels an in-progress request. In chats with AI history access,
the history tool returns recognized speech as `text` with
`voiceTranscript: "local"` or `videoTranscript: "local"` and attempts to decode up to
two eligible speech notes per page. Notes over the size or duration limits
are marked unavailable without using a decoding slot. BB verifies that each decoded note is still present and shareable before returning the page. The tool marks unavailable transcripts and returns
text only. Local transcription accepts voice messages up to 10 minutes and
round video messages up to one minute, with a 16 MiB limit per note.
The chat shows the applicable limit if the note is too long or large to decode.

Create an anonymous poll in a group, channel, or forum topic when your Telegram permissions and installed TDLib support publishing it.
To create a poll with only one choice, use **Remove last option**. This
requires a recent TDLib. When Telegram displays
voting results, BB shows the percentage and the reported number of votes
for each option.
In groups and forum topics, enable **Show who voted for each option** to publish a poll with visible votes. Channel polls are always anonymous.
For a channel poll, open **Who can vote → Set voting restrictions**. Require
at least 24 hours of channel membership, select eligible countries, or apply
both rules. BB uses the country list and selection limit reported by TDLib.
The published poll shows the restrictions and any reason Telegram gives for
blocking a vote.
Once Telegram shows the results of a poll with visible votes, use **View voters** next to an option to see who selected it.
In a regular group poll with visible votes, enable **Let participants suggest
answers**. Once the poll is published, **Suggest an answer** adds a new
choice when Telegram allows it. Use **Remove answer** on a suggested choice
to verify that Telegram allows removal and review the exact answer before
confirming removal for everyone.
Use **Links for answer options** to attach an HTTP(S) link to a choice.
Use **Locations for this poll** to add coordinates to the question, a
choice or a quiz explanation. To name a place, add its name and address.
Use **Photos for this poll** to attach a JPEG, PNG or WebP image to the
question, a choice or a quiz explanation. The editor previews the selected
files, and BB prepares them as JPEG when you publish. Each of these slots
accepts one attachment.
In a chat, topic or Business quick reply, use **Files for this poll** to attach a document,
MP3 or M4A audio, a GIF, or an MP4 or MOV video. Answer options accept a
GIF or video. BB streams the files between the editor and the Mac when
you publish or save the poll and offers cancellation before dispatch to
Telegram. Under **Stickers for answer options**, choose from an installed
sticker pack.
In **Show messages** for a quick reply, previews include the poll's photos,
stickers, links and locations. Use the player for supported video, GIF and
audio, or **Download** to save a file. Open **Explanation** to see its
attachment when Telegram provides one.
Use **Live photos for this poll** to attach a paired photo and clip to the
question, an answer or a quiz explanation. The section accepts separate
files or an imported Motion Photo in JPEG, AVIF or HEIC. This works in
the conversation and quick reply poll editors.
For a Live Photo in a conversation, poll or quick reply, use **Load live
photo video** beside the still image or in the enlarged photo viewer. In a
conversation album, the viewer follows the selected photo and stops the
previous clip when you move to another picture. Playback loads on request
and supports paired MP4 or WebM clips with a known size. Reveal a photo
spoiler first when one is present.
To send one from a conversation or forum topic, choose **Live photo** in
the media composer and select a JPEG, PNG or WebP still and a separate
MP4 or MOV clip. BB prepares the pair as one Telegram photo message.
Caption formatting, spoilers, silent send and scheduling use the same
controls as other media.
For an Android Motion Photo stored in a single JPEG, AVIF or HEIC, choose
**Import Motion Photo** in the same editor. BB reads its embedded MP4 or
MOV and fills in both files before you send. The HEIC still is identified
by filename and decoded on the Mac during preparation.
In the media album editor, use **Import Motion Photos into album** or add
a motion clip to a selected photo. Each pair occupies one album position
and moves together when reordered.
In a Telegram Business quick reply album, use **Import Motion Photos into
shortcut album** or add a clip to an album photo. Open **Show messages**
to review the saved order and load the motion video.
BB displays links, shared places and photos in published polls. Question
and answer photos load when visible. Select a photo to open the larger
version when Telegram provides one. An available quiz explanation loads
its photo when you expand it. A published poll can play supported video,
audio and GIF attachments when Telegram reports an exact file size.
Use **Download** to save an attachment when Telegram permits it.
Open **Vote history** to see the graph when Telegram makes statistics
available. Move the time slider to read exact counts. Select **More detail
for this time** when Telegram offers a more detailed graph.
Under **More poll settings**, add a description, shuffle answers, or disable vote changes in a regular poll. These options require a recent TDLib.
Use **Close after** to set how many minutes voting stays open. A timed poll can hide results until it closes. BB shows the closing time when Telegram supplies it.
Enable **Quiz mode** to mark correct answers and add an optional explanation. Older TDLib versions support one correct answer. BB shows the correct answers and explanation once Telegram makes them available.
Open **Checklist** in the media picker to create one in a supported chat or forum topic with Premium. Enter the title and tasks, then choose whether others may add or complete tasks. Telegram checklists show the tasks and completion count. With Premium and Telegram’s permission, select a task’s checkbox to mark it complete or reopen it. BB checks the task’s current status before updating it. Use **Add checklist task** to append a task to an existing checklist where Telegram permits it. **Edit checklist** updates its title, task text, order, and collaboration settings. You can remove a task while keeping at least one in the list. Completion marks stay attached to retained tasks. Formatting remains on unchanged labels.

Answer Telegram polls from the conversation, a forum topic, or a search result. BB shows results and
allows changes to your vote when Telegram permits them. Use **End poll** on a poll you can edit to close voting for everyone. You can pin and delete
messages inside a forum topic when your Telegram permissions allow it. You can
also attach a photo or a document to the open topic. Paste a screenshot into a conversation or topic to attach it, or use **Attach photo** for JPEG, PNG, or WebP. BB encodes photo attachments as JPEG. Use **Attach document** to keep the original format. Select a reply’s
quote to view the original and surrounding messages from that topic. Use the
search icon in the topic to find text or media within it.

Run the BB server on a Mac with Apple command-line tools (`/usr/bin/python3`)
and TDLib (`brew install tdlib`). For a nonstandard TDLib installation, set
`MAKOSH_TDJSON_PATH` in the BB **server** environment to its dylib path.
Open **Agents** in BB to see the loaded version. TDLib 1.8.0 uses 32-bit file
sizes and predates forum topics. Its JSON interface also lacks chat boosts,
current emoji status catalogs and rich message translation. For these features,
use a current build of TDLib and restart the BB server with
`MAKOSH_TDJSON_PATH` set.
Community administrators can select **Show banned members** to browse bans
across the community with the [optional TDLib extension](tdlib/README.md). Moderators with ban rights can review and remove a ban directly from the list.
The standard TDLib build supplies the count. The extension also displays communities explicitly
assigned to each folder and keeps their pin order alongside chats. Open **Community folders** in the community details to add a collapsed community to a folder or remove its membership. TDLib queues the change for Telegram sync.
Telegram upload limits are 2000 MiB for standard accounts and 4000 MiB
with Premium and a compatible TDLib. TDLib 1.8.0 caps uploads at 2000 MiB. Use a separate
BB profile to evaluate a new version before migrating an existing TDLib database.

Set `MAKOSH_TELEGRAM_CREDENTIALS_FILE` in the server environment to the absolute
path of the private Makosh Telegram app configuration. It must be a regular
file owned by the server user, with mode 0600. It contains two settings:

```dotenv
MAKOSH_TELEGRAM_API_ID=<app ID>
MAKOSH_TELEGRAM_API_HASH=<app hash>
```

If BB was launched without these environment variables, set `tdlibPath` and
`credentialsFile` in BB's Telegram plugin settings, then open the Telegram pane
to connect. The environment variables take precedence when set.

The native Makosh project keeps this input at `.local/telegram-build.env`.
The runtime reads the pair without copying the file or reusing Makosh's
account session. BB stores a separate TDLib database for each BB profile
with a generated encryption key in BB secret settings.

Open the **Telegram** pane. BB opens the existing local session if one is
available. When Telegram requires sign-in, BB prepares a QR code automatically.
Scan it from a phone already signed in to the desired account. Use
**Connect Telegram** to retry after cancelling or after a connection error.
The plugin reads the main chat list, archive and Telegram folders, plus recent message text and captions. Forwarded messages show their source when Telegram makes it available. Visible chat rows load the Telegram avatar. A small preview or initials are shown while it loads. BB retries a failed avatar download while the avatar is visible. Incoming messages display the sender name and avatar where available. In groups and forum topics, your messages also display the current sender avatar where available. BB displays reaction counts when TDLib provides them. Use **Add reaction** to choose a standard emoji that Telegram allows for that message, or select your reaction to remove it. The People, Groups and Channels filters apply to the loaded list.
Use **Attach video** in a chat or **Attach topic video** in a forum topic to send MP4 or MOV as a Telegram video. BB reads metadata with FFprobe. FFmpeg converts SDR HEVC to H.264, keeps compatible H.264 video when repackaging MOV, and converts incompatible audio tracks to AAC. If BB cannot prepare a video, use **Attach original as document** to keep the file and caption. This also works for HDR HEVC MOV. Video uploads use the same file limits as documents. **Attachment delivery options** schedules a single photo, video or document or sends it without sound in chats and forum topics.

Use **Audio file** to attach an MP3 or M4A track and **GIF file** to attach a
local GIF, MP4 or QuickTime clip in a chat or forum topic. From an attached
video, select **Send as GIF** to send the same file as a silent animation.
The caption and delivery settings carry over. Switch back to return to the
video's own quality and cover settings. Both file panels accept a formatted
caption and support silent or scheduled delivery. Audio displays the title
and artist when the file includes them. GIFs support spoilers and caption
placement. Choose **Trim GIF** to set and play a time range before sending.
The local GIF preview requires a browser with WebCodecs image decoding and
supports files up to 32 MiB, 600 frames and 16 megapixels per canvas. QuickTime
preview requires browser playback support. FFprobe validates the media and
FFmpeg converts the selected range to a silent H.264 Telegram animation.
For compatible BT.2020 PQ and HLG input it maps HDR to BT.709 SDR.
Dolby Vision conversion remains unavailable. Preparation or send failures
keep the draft and selected range.
Use **Audio album** or drop two to ten MP3 and M4A files into a chat or
forum topic to send them as one group. Reorder the tracks and choose a
shared caption or individual captions. Received audio albums show a
vertical track list with titles and artists when Telegram provides them.
Music keeps playing as you switch chats or forum topics in Telegram. The
player above the chat list offers **Open source message** and, for albums,
**Previous track** and **Next track**. Playback advances through the
available tracks in the selected album. **Shuffle** keeps the current
track playing and changes the order of the other tracks. Use **Repeat**
to loop the current track or the entire selected album.
Open **Queue** to see the playback order and choose a track directly.
In **Chat details → Shared audio**, playing a track starts a queue from
the current results. The queue continues after leaving the chat. At the
end of the loaded tracks, playback or **Next track** fetches older results
using the same search filters. **Load older tracks** in the queue adds
more results while the current track keeps playing.
The system media controls show the current title and artist on supported hosts.



Bot HTML widget messages show their caption. **Show widget preview** loads
the current message and displays supported static text, lists and tables.
The preview has no interactive controls. Bot scripts and external resources
are omitted.

For a single attached video, open **Edit video** to set the start and end,
preview that range, choose a quality limit and use the current frame as the
cover. The full range defaults to **Original**. For compatible H.264 or HEVC
with AAC or no audio, BB keeps the original MP4 or copies compatible MOV
streams into MP4 and sends the cover separately. Trimming switches to encoded
quality. Choose a quality limit to encode a compatible SDR source even when
keeping the full range. BB estimates the output size and applies the edit when
you send. The original file stays in the draft until delivery, and **Reset
video edits** restores its unedited settings. The editor requires a preview
the browser can play. BB uses the default video track for editing and
cover extraction when a file has multiple tracks. Compatible BT.2020 PQ
and HLG clips can be trimmed or
resized as 10-bit HEVC with the original HDR transfer and color tags.
When FFmpeg supports perceptual tone mapping, BB makes the cover an SDR JPEG
and keeps the video in HDR. With a compatible FFmpeg build, single-layer
Dolby Vision 8.1 and 8.4 support trimming at the original frame dimensions
and SDR covers. With `dovi_tool` installed on the BB server, BB can also
resize supported profile 8.1 and 8.4 videos. It scales the active-area
offsets for every scene and checks the resulting metadata and video timing. A
nonzero offset also requires FFmpeg with the `dovi_rpu` and `setts` filters.
For footage with active-area offsets and a display transform, keep the
original or use a quality limit that fits the source dimensions.
With `hdr10plus_tool` installed on the BB server, BB can preserve HDR10+
metadata when trimming or resizing a HEVC clip with single-window metadata
on every frame. BB verifies the selected frames' timing and metadata before
sending, including clips with variable frame rates. Use Original for
multi-window metadata or dynamic fields the tool cannot round-trip.
Original also works without the tool.
The same editor is available for each video in a regular album or formatted
message. In an album, the edit follows its video when you reorder or exchange
the draft. Original video quality applies to the other videos in that album.


Use **Edit caption** on your editable photos, videos, GIFs, audio and documents to change or clear the caption. On photos, videos and GIFs, **Show caption above media** moves an existing caption above or below the media.

For a streamable MP4 with alternatives supplied by Telegram, open the video
player and use **Video quality** to select an available H.264 resolution or
return to **Original**. Switching keeps the playback position, speed,
volume, and whether the video was playing or paused. If playback fails,
**Video quality** stays available. Switch to another resolution or retry the
current one. BB restores the last known position and playback settings.
Editing a regular video's caption keeps its playback position. Replacing the
video starts the new file from the beginning.
If another audible track started in the meantime, the recovered video stays
paused.
For visible videos with automatic playback enabled, BB uses a fitting
alternative under the chat's playback size limit when one is available.
**Video quality** shows the selected resolution. Reopening the player
manually offers the original stream.
For manually opened streaming videos, hold the pointer over **Video seek
preview** to see a frame at that time. Drag the slider and release to seek.
The slider also supports keyboard navigation.
Open an audio or video player from the keyboard to focus playback after it
loads. Use **Space** to play or pause and **Left/Right** to seek. **Escape**
closes the focused player and returns to its open button. In a supported
browser, use **Fullscreen** or **⌘/Ctrl/Alt+Enter** on a focused video.
While fullscreen, **0–9** seek to 0–90% of its duration.

In **Telegram settings → Folders → Manage folders**, select **New folder**
to create a folder or select an existing folder to edit it. Enter its name
and choose **Parent folder** or **Top level**. Saving writes the full name
to Telegram. For example, choosing `IT` as the parent of `Dev` saves
`IT.Dev`. The 12-character limit includes the dots and the entire path.
Each save applies to the selected folder.

Telegram folder names containing dots appear as a nested tree. When the
selected folder changes, BB reveals its parent branches. Collapsing a parent
keeps the expanded or collapsed state of its nested branches. With focus in
the tree, use **Right** to expand a branch or enter its children, **Left**
to collapse it or focus its parent, and **Up/Down** or **Home/End** to move
between visible controls. **Enter** activates the focused control.
BB uses Telegram's position for **All chats** in the sidebar. With Premium,
you can move it alongside custom folders in **Manage folders → Folder order**.
On startup, BB opens the first folder in Telegram's order when there is no
conversation to restore.

Open **Chat details → Shared media** to browse the conversation’s photos,
videos, files, links, audio, voice and video messages, and GIFs in the
conversation pane. Use the toolbar to search, filter by date, switch between
the media grid and list, or select messages. Only the result feed scrolls.
During initial loading, the gallery or list shows placeholders in the feed.
The **Links** tab shows destinations and their domains in a compact list.
Select a link to view its preview, copy its address, or open its source message.
Telegram invite previews show the chat name, description and member count when
available. For a web link without a saved description, **Load link preview**
requests page metadata from Telegram.
More results load when you reach the end. **Back to conversation**
returns to the chat.

When the Telegram pane reloads, BB reopens the last conversation and forum
topic used by the current account in that browser profile. BB checks the
chat, folder membership and topic with Telegram before opening them.
If a topic was deleted, BB opens its parent chat. If the saved folder
is no longer available, BB uses All Chats or Archive.

In All Chats, search finds known chats by name. When you type, the selector inside the search field switches between **Chats**, **Messages**, **Media**, and the additional scopes under **More…**. Clear the field to return to your chat list. To browse media or public directories without a query, open **Chat list actions → More search options**. Enter an exact public `@username`, `https://t.me/username`, or `tg://resolve?domain=username` link to open a public chat, group, or channel. Use **Join** or **Request to join** when Telegram offers the option. To withdraw from a group or channel, open **Chat details**, choose **Leave group** or **Leave channel**, and confirm. For an owned supergroup or channel that Telegram allows you to delete, choose **Delete group** or **Delete channel** and type its name to confirm deletion for everyone. In **All Chats**, use **New group or channel** to create and open a private Telegram group or channel. Paste a Telegram message or topic link in **All chats** and select the result to open it. Public chat, message and topic links support Telegram's `t.me`, `telegram.me`, `telegram.dog` and `tg:` forms, including public username subdomains on `t.me`. Message links can open a message inside a thread or an individual item in an album. Use **Copy Telegram album link** below a group or channel album to copy a link to the whole album. When opened from a link, nearby album items appear together and the linked item stays highlighted. A forum link to message 1 opens the General topic even if the first message is unavailable. For timestamped links to supported audio or video attachments and Telegram-provided preview media, **Load player from** opens the player at the linked time. Preview cards can play supported GIFs, voice notes and video notes supplied by Telegram. For a video preview, BB uses the card’s own start time when the message link does not specify one. A timestamped message link selects the video slide when a link preview album contains exactly one video. In group and channel players, **Copy Telegram playback position link** copies a link to the current position. Links to an individual checklist task or poll option highlight that item inside the message. In supported groups and channels, use the link button beside the task or option to copy its Telegram link. Click a message, forum topic, or channel comment link in the conversation to open its target directly in BB. Select a public chat link or an @username mention in a conversation to open the corresponding chat, group, or channel. Select a sticker or custom emoji pack link in a conversation or paste it into All Chats to preview it. Use **Install sticker pack** or **Install emoji pack** to add it when Telegram permits. Private invite links show the group or channel before you choose whether to join. BB accepts both web and `tg://` links for chat and folder invitations. Select an invitation in a conversation to open its preview in All Chats. Open paid invitations in Telegram to review the subscription. Paste a Telegram shared-folder link in **All chats** to preview it and choose which chats to add. Telegram joins selected chats if needed. In folders and Archive, search shows only results that belong to the selected list. BB displays dotted Telegram folder names as a tree. For example, `itq.evoca` appears as `itq → evoca` and still opens the original Telegram folder. A collapsed branch shows a dot when any of its subfolders have unread chats. Open **Manage folders** in the sidebar to create, rename, change rules, or remove a Telegram folder. The folder selector and the editable name show the sidebar path. In an existing folder, use **Folder invite links** to create, view, copy, rename, or revoke its invitations. Telegram determines which chats can be shared, and you choose which ones to include. Use **Edit shared chats** to update the selection for an existing link. Shared folders have a **New chats from the owner** section where you can check for new chats, add selected chats, or hide the suggestions. Use **Folder icon** when editing an existing folder to choose its sidebar symbol or let Telegram select it automatically. BB displays folder colors in the sidebar and colored labels on member chats when Telegram folder tags are enabled. Use **Folder tags** to turn them on or off with Premium. With Premium and folder tags enabled, use **Folder color** when editing an existing folder. Under **Folder order**, move folders up or down and save their order in Telegram. Under **Recommended folders**, load and add Telegram’s suggested folders. Removing a folder leaves its chats in your account. In a direct chat, **Contact profile** in **Chat details** shows the public usernames and any bio, phone number, or birthday Telegram shares with the signed-in account. In a direct chat, open **Groups in common** in **Chat details** to see shared groups and open one. In eligible groups and channels, **Send as** in **Chat details** shows the current posting identity and lets you switch to another identity Telegram offers. The composer shows the active identity when sending as a group or channel. Use **Chat folders** in **Chat details** to include or exclude that chat or let the folder rules decide. For groups, **Member visibility** in **Chat details** shows whether the member list is hidden from non-admins and lets eligible admins change it. The **Aggressive anti-spam** section shows the Telegram setting and lets eligible admins enable or disable it. **History for new members** controls access to older messages in eligible private groups. Owners of groups and channels can change **Content protection** in **Chat details** to restrict saving, forwarding, and copying. In **Public username**, anyone with access to the chat can copy its active public links. Owners can change or remove the editable username of a supergroup or channel. BB checks availability before saving a new name. In eligible groups, **Approve new members** changes approval for direct joins while retaining existing invite-link settings. **Join to send messages** controls whether people must join a linked discussion group before posting. In **Forum topics**, owners can switch eligible supergroups between a single conversation and topics. Open **Chat details** to pin or unpin the chat in the current list or folder, mute notifications for 1 hour, 8 hours, 1 day, or 7 days, or restore Telegram notification defaults. Select **Custom duration** in a chat or topic to mute for a time between 1 minute and 365 days. For temporary mutes, BB shows when notifications resume. In a chat or forum topic, use **Notification sound** to inherit the sound, use the default sound, turn the sound off, or select a saved Telegram sound. Open **Notifications** in a forum topic to change its mute, preview, pin and mention settings or inherit the group defaults. Use **Message preview in notifications** to show or hide message text for the chat. Override notifications for pinned messages, mentions, and stories in the same section. You can also hide the story author and choose a separate sound for story notifications. **Saved** opens the signed-in account’s Saved Messages. Use **Saved by chat** to browse messages grouped by their original source, including My notes and Hidden authors. Use **Find saved sources** to search source names across the list. Use **Open original chat** when Telegram still exposes the source chat. Open a source and scroll toward the end to load earlier saved messages. BB keeps the visible message in place as the next page arrives. An open source refreshes its latest messages. If a gap separates the latest page from the loaded history, use **Jump to latest saved messages**. Use **Search saved messages** to find matches within the source. Filter by photo, video, document, audio, voice and video message, GIF, link, or pinned message with or without a text query. When Telegram returns saved tags for the source, select a tag from **Saved tags** to search by it. **Jump to date** opens the most recent messages on or before the selected date within that source. Use **Open in Saved Messages** to see a message with its neighbors and return to the same source results. In a source, you can also copy a message reference, forward messages, and use the media and poll actions that Telegram allows. Use **Edit message** or **Edit caption** where Telegram allows changes. Use **Manage message pin** to pin or unpin a message in Saved Messages. **Delete message** asks for confirmation and deletes the saved copy in your account. Pin or unpin sources to change their position in Telegram’s Saved Messages list. Use **Move up** or **Move down** to reorder pinned sources. **Refresh** fetches

Select a Telegram bot start link in a conversation or paste it into **All Chats**. Choose **Open bot chat** to view the conversation or **Start bot from link** to send its start parameter. Use **Bot commands** beside the composer in a direct chat, group, or forum topic. Choosing a command places it in the draft and keeps any existing arguments. In groups and topics, BB adds the bot’s username to target the command. For inline queries, type **@bot query** at the start of the draft and click **Search @bot**. Available thumbnails load as results come into view. Click the bot’s username on a sent inline result to use that bot in the current composer. Select a result to send it to the current conversation or topic. An active reply and its selected quote also apply to the bot result, including replies restored from another conversation. For bot reply keyboards, click a text button above the composer to send its label. The composer keeps your draft. A one-time keyboard closes after Telegram confirms the reply. Bot messages also display inline action, web-link, and copy-text buttons. Inline and reply keyboards display the supported button colors and custom emoji supplied by Telegram. A profile button opens Telegram contact details after BB checks the current message. A bot button that targets inline search in the current chat or topic puts the bot’s query into the composer. For a button that offers a choice of chat, BB lists eligible chats and puts the query into the selected chat’s draft. In a forum, select an open topic and choose **Use bot query** in its composer. BB asks before replacing an existing draft. Mini Apps launched from an inline result can also return a query to an eligible chat or forum topic. Click an action to send its callback. BB checks the current message before calling the bot, shows any reply, and asks before opening a link. Supported Telegram links from the button or the reply open inside BB.

updated chats. Telegram shows startup progress while it checks the connection
and loads the initial chats. The fictional workspace is available to the
development harness through `TelegramPage` and its test fixtures.

Open **All pinned messages** to review pinned messages. Use the pin action on a result to remove just that pin. Choose **Unpin all messages** and confirm to remove the pins if Telegram grants permission. In a forum, open the pinned list inside the topic to remove that topic’s pins.

In the Telegram pane, **Send message** posts text directly to the open chat. Use **Forward message** to choose another chat or a specific forum topic and forward a Telegram message while retaining its original attribution. Use **Recipient folder** to browse or search a Telegram folder without changing the open conversation. Use **Browse communities** in the forwarding form to choose a joined community, then select a chat the account can access, including chats inside a collapsed community. To add a separate message before the forward, fill **Comment (optional)** in the review and choose **Forward with comment**. The comment uses the same destination and silent or scheduled delivery settings. BB waits for Telegram to confirm the comment, then checks the forward again. If Telegram confirms only part of the operation, BB shows which part was confirmed. Use **Reply** on a message to send text, a photo, or a document as a reply. BB verifies the original message before accepting a document upload and again before sending it. **Edit** is available for your editable plain-text messages in chats and forum topics. BB refuses to overwrite a message that changed after you opened the editor.
Open **Send options** to send a text draft silently or schedule it at a local
date and time. Scheduling in Saved Messages creates a reminder. The panel
lists scheduled messages for the conversation and lets you cancel them.
Use **Use Telegram draft** to load a Telegram text draft with its supported styles and links. Choose **Save draft to Telegram** to sync the current text, styles, links, and link preview choice, or empty an opened draft and choose **Clear Telegram draft**. BB checks the last seen draft before saving. If another device changed it, choose **Review newer Telegram draft** to compare it with the text in BB. Then use that version or explicitly save your local draft.

Press **Ctrl+S** in a chat or forum topic’s composer to set aside a draft or swap it with a previously set-aside draft. Text, inline formatting, links, custom emoji, and the link-preview choice move together. A single attached photo, video, or document travels with its caption and delivery options to a chat or topic that can send that type of file. A reply can move to another conversation with its selected quote and any single attachment if Telegram allows replies from the original message and the destination accepts the attachment. The draft stays in memory for the selected account while the BB panel is open. After restoring a reply in a different conversation, the media composer can send voice and video notes, stickers, GIFs, albums, formatted messages, checklists, contacts, and locations with the original reply reference. BB rechecks the source before sending. In a chat or topic that supports polls, **Create poll** also uses the active reply.

In the album composer, press **Ctrl+S** from the caption or file picker, or select **Exchange album draft**. Open an album composer in the destination to restore the file order, formatted caption, presentation, and delivery options. This works with regular photo, video, and document albums where Telegram permits all the files. An album with a reply keeps the selected quote and source across chats and topics when Telegram still allows the reply. Exchange uses the account’s single draft slot, so restore an existing text or attachment draft in the message composer before stashing an album.

In a new **Formatted message**, use **Ctrl+S** in a block or select **Exchange formatted draft**. In the destination’s formatted editor, the same action restores the block order, formatting, local files, and delivery options if the conversation supports the draft. The formatted editor also restores the reply and selected quote after checking the source. A reply restored in either media editor applies to that draft, independently of the ordinary message composer. All three editors share the account’s draft slot. A draft is restored through its corresponding editor.

Pressing **Ctrl+S** in the ordinary message field can also open the editor for an already stashed album or formatted message. Your ordinary draft stays in the field. If the destination editor already contains a draft, use its **Exchange** button to swap with the stashed one.

**Ctrl+S** also exchanges drafts between the album and formatted message
editors. BB opens the editor for the restored draft and leaves the other
draft set aside. An existing draft in the destination editor blocks the
exchange and keeps all drafts available.

In a group or forum topic, **Ctrl-click** or **⌘-click** the reply button
to choose another chat or topic. You can also start a reply, choose a quote,
and select **Reply in another chat**. BB checks the source message and the
destination before opening the new reply. Existing reply drafts are
preserved in both conversations. The reply stays in the composer until
you send it.

Select a reply’s quoted passage or original-message button to open the source in its chat or forum topic. BB scrolls to the quoted passage and highlights it when its recorded position still matches the original text or caption. Use **Back to reply** after following a reference to another chat or topic.
If Telegram does not confirm delivery or returns a reply that does not match the selected message, check the history before retrying.

Use a local, trusted BB server profile. BB's SDK distinguishes other plugins
from BB clients, but does not distinguish the browser UI from local clients
that can call plugin RPC. The plugin refuses calls from other plugins, keeps its manual RPC out of
BB discovery, and does not register mentions. A process with the owner’s BB
credentials can still call the manual client RPC directly. Agent approvals
trust the decision supplied by BB. Give agents access only to the tools and
credentials appropriate for their role.

The **Allow agents to request Telegram sends** setting is off by default. When
enabled, `makosh_telegram_request_send` opens a BB confirmation with the exact
draft and chat picker. A single recipient is selected by default. BB checks
the destination name and chat type again after the user confirms. The tool receives delivery status
only. It does not return Telegram messages or recipient names. The picker uses the main list by default. A recipient query can show matching chats or Saved Messages. A public @username or t.me username link resolves one chat for review. Use **Copy chat reference** in the header to pass the exact recipient ID to the tool.

Open **Chat details** in the conversation header and select **Allow AI to
search and read this chat**. Access starts off for every conversation. BB
stores permissions for the signed-in Telegram account. Old profile-wide
settings grant access to no conversations. Turning the switch off cancels
pending agent reads. Signing out clears chat permissions for the signed-in
account. Permissions for other recognized accounts are stored separately.
BB checks conversation permissions on each read and search, including in threads opened before
the permission was granted. If a saved provider session lacks the native tool,
the agent can use the `telegram` commands in BB's generated `plugin-commands` skill.
Run `bb telegram --help` for the available operations and use the command's
`--input-stdin` option to pass the same JSON parameters on standard input.
An idle runtime can be stopped with `bb thread stop` to refresh command discovery
on the next turn while retaining the provider conversation. The commands use the
same per-chat access and send confirmation as the native tools. Keep a sending
command running while the owner reviews the form, since disconnection cancels it.
Use `namesOnly: true` for fast local title lookup (up to 40 chats).
Closed chats expose only ID, name and `approval_required`. History, topics or
message search for a specific closed chat asks in the BB thread to enable
account-wide AI reading of that chat until revoked. Wait for the result.
Otherwise discovery also searches enabled chats for the phrase within inclusive UTC dates. Search returns chat references and matching
indicators without message snippets. Follow its `next` cursor while it is present.
Chat discovery, message search and history exclude scheduled and ephemeral
records. BB checks the chat's current protection before returning results.
If sharing becomes unavailable during the request, BB withholds the result
and any new cursors or reply tokens.
Use `makosh_telegram_search_messages` with the exact chat ID to search text
and captions across authors. Supply the inclusive UTC dates and an optional
`forumTopicId`. A result gives the message ID, author, date and a short
excerpt. Follow `next` with the same scope and query, including after an
empty page. Use history for full context or local speech transcripts.
Read history separately with the exact chat ID and the same dates. It returns a page of
results across all authors, including available text and captions. Pass the
returned `before` cursor with the same chat and dates until it is null.
Keep the same BB thread and forum topic for every page. If BB reports that
a cursor expired or permissions changed, restart the read without `before`.
Use a message's `replyToken` to propose an exact reply in the same BB thread.
A voice or video note with a verified local transcript can be the reply target.
The BB confirmation displays the transcript. BB checks the original note again before sending.
BB confirms the reply in its sending dialog and checks the original before dispatch.
Secret chats and protected content are withheld. Telegram's content licensing
terms specify consent of all relevant users for a limited AI exception.
See https://telegram.org/tos/content-licensing.

BB displays text, headings, quotes, code, lists, and tables in Telegram rich messages. Embedded photos open in the photo viewer. Embedded videos, GIFs, audio, and voice messages can play in BB, and supported embedded documents can be downloaded. Content protection and media spoilers still apply. The composer’s **Formatted message** action lets Telegram Premium users send headings, paragraphs, quotes, code blocks, lists, tables, and embedded photos, videos, and files in chats where Telegram accepts rich messages. It uses the limits reported by TDLib and keeps the ordinary chat draft separate. Formatted drafts, including selected attachments, stay in BB memory when you close the editor or switch chats or topics. You can edit sent formatted messages whose blocks the editor can reproduce, including paragraphs, headings, regular and expandable quotes, code blocks, and standard lists and tables. You can also add photos, videos and files, or replace eligible embedded attachments. Move or remove existing supported media and change their captions in the same editor. BB uploads only new files and keeps other attachments by their Telegram references. Choose a size for each heading and enter an optional language for each code block. BB displays the selected size and language and restores both when you edit the message. For standard tables, you can set a caption, show or hide borders, alternate row colors, and use compact cells. BB restores these settings and supported inline formatting in the caption. Tables with merged, hidden or formatted cells use an individual cell editor that keeps the table structure and alignment. For a plain table, open **Edit individual cells** to use the same editor. Focus a cell and choose **Merge right** or **Merge down** when the adjacent cell is empty. **Split cell** keeps the original contents in the top-left cell. Pasted text can add supported styles and links to table captions and quote attributions. Add a **Divider** to separate sections. Choose **Formula** to add a standalone LaTeX expression with a live preview. To insert an inline formula, type its LaTeX in a formatted block or attachment caption, select it, and choose **Mark as inline formula**. Edit the source in the text field or select it and choose **Remove inline formula** to return it to plain text. Quote, block quote and expandable quote blocks accept an optional attribution. Choose **Block quote** for separately editable paragraphs. BB preserves supported inline formatting in the paragraphs and attribution. Choose **Formatted list** to give each item its own paragraphs and optional checkbox. Use bullets or choose decimal, letter, or Roman numbering with explicit values. You can edit existing formatted lists with these markers and preserve supported inline formatting in their paragraphs. Select text in a text block or attachment caption to apply inline formatting. In supergroups and forum topics, use **Group emoji** in a formatted text block or attachment caption to insert an emoji from the assigned pack. The picker also works when editing sent formatted messages and formatted group welcome messages. Paste from the clipboard to keep supported inline styles and web links. Use **⌘/Ctrl+K** to add or edit a link. Use **⌘/Ctrl+B**, **I**, or **U** for bold, italic, or underline, **⌘/Ctrl+Shift+M** for monospace, and **⌘/Ctrl+Shift+N** to clear formatting in the selection.

On first opening a conversation, BB loads up to 50 already-read messages before the unread ones. If everything is read, BB opens the latest 50 messages. Scroll to the oldest visible message to load more history automatically. At the beginning of the list, Arrow Up, Page Up or Home also loads the previous page when the list has focus. Older messages are inserted above the current view without losing your reading position. Overlapping pages keep each message once and an unchanged pagination cursor ends further requests. When a preview grows inside a message clipped by the top of the viewport, BB uses the next visible message start to preserve the reading position. BB restores each chat or forum topic to its own recently viewed position when you return, including after switching between workspace, split and compact views in the same browser tab. If the recent history page has been evicted, **Resume reading** requests the surrounding messages. Use **Jump to latest** to return to the newest message. **Jump to unread** takes you to the unread divider or opens the first unread message with surrounding context. A forum topic uses its own read position. When new messages span multiple pages, BB loads the intervening pages before updating the open conversation. When Telegram reports an edit to a loaded message, BB updates that row in the open chat or forum topic and keeps the current reading position. In nearby messages, edits update the affected row. Search asks Telegram to recheck the affected page so a message that stops matching drops out of the results. Global message and media search follows the same rule. For public posts, use **Refresh public posts** when BB reports a changed result.

Chat and topic history show the time beside message actions. Hover over the
time to see the full date and time. Dates between messages can open the calendar
where jumping to older messages is available. File cards show the filename and
size when Telegram provides it, and open the download with a single click.
Icons follow the file extension or the available media type.

Open a photo for the carousel in the Telegram panel. On mobile, the carousel
opens fullscreen. Photo albums use a tiled layout and start on the photo you
selected. Use the arrow buttons, arrow keys or a touch swipe to move between photos.
Open **Message options** from a message's ellipsis, by right-clicking, by holding
a message, or with Shift+F10 on a focused row. **Message information** opens the
right BB panel in the full workspace and a sheet in split view. Swipe right to
reply, or left to open the message information.

If a visible message becomes part of an album while you scroll, BB keeps
that message at the same position as previews load above it.

BB remembers the open conversation and forum topic when you reload. Use
**Back to chats** or press **Escape** from the conversation history to close
it and clear the saved destination. Selecting another folder, Archive or
Saved also clears the previous conversation's destination.

Incoming formatted messages support link and copy buttons in rows and inline.
Hover over a link button or reach it with Tab to see its destination. BB asks
before opening external links from formatted messages. Copy buttons write
their supplied text to the clipboard when activated.

In the formatted-message editor, add a block and choose **Button row**.
Set its alignment, then add link or copy buttons with labels and styles.
Select text in a label and use the formatting shortcuts, or paste text with
formatting. When editing a sent message, BB restores supported labels and
their formatting so you can update an individual button or reorder the row.
To place a button inside a paragraph, select its label in the text and choose
**Turn selection into a button**. Configure the action and label in its
**Inline button** section. **Convert to plain text** removes the action.
In an empty formatted paragraph, type **/** to open the block picker and
continue typing to narrow the list. Use the arrow keys and **Enter** to
choose a block. **Escape** closes the picker and keeps the text.

Choose **Import HTML or TAR** in the formatted-message editor to add paragraphs,
headings, quotes, lists, tables, and code from a local HTML file. BB adds
the supported blocks to your draft for review. Remote media and active
content are skipped.

Select a formatted message and choose **Save as HTML** to download its text
and supported formatting. BB's HTML files can restore link and copy
buttons, inline and block formulas, and code language labels on import.
Review those controls in the draft before sending. Telegram's copying
restrictions apply.

For selected formatted messages with files, **Save HTML and attachments**
downloads a TAR archive with `messages.html` and the available original
attachments. The HTML links to the extracted files. Spoiler media is
omitted, and unavailable files are identified in the HTML.
Open the TAR directly in the editor to restore its local files and their
captions in draft order. Photos and supported videos keep their media
block types. Other attachments are restored as file blocks.

When a formatted message contains several playable audio tracks, BB plays
them in message order. Use **Previous track** or **Next track** in the
player to move between tracks.

BB opens a conversation or forum topic at Telegram's last read message when
newer history exists. Scroll down to load newer pages. If Telegram has no read
position yet, BB starts at the first unread message. Incoming messages advance
the read position as they appear in the visible conversation.
When the unread boundary is loaded, **Jump to unread** focuses the first
unread message. In a forum topic, use **Jump to unread topic messages**.
At the end of a channel or forum topic, **Next unread channel** or
**Next unread topic** opens the named destination at its usual read
position. When the destination is on another page, **Find next unread**
checks available folders and Archive for channels or later pages of the
same forum for topics. Scrolling to the end keeps the current conversation
open until you choose the action.

While a conversation is open, new Telegram messages refresh its recent history
and the selected chat list. Earlier pages and local drafts stay in place. Use
**Refresh** when the BB connection was interrupted.

After an approved read, the agent receives a reply token for that message.
It can propose a reply with the token. The approval shows the source message
and locks the destination to the original chat. The token works for at most
ten minutes in the same BB thread and Telegram session, and can be used once.
The plugin verifies the original text immediately before sending. When
TDLib identifies the source as a forum message, BB shows the topic in the
approval and sends the reply to that same topic. Manual replies also use
the original forum topic.

Scroll to the bottom of the chat list to load up to 40 more chats in the
selected folder. The open chat and its draft stay in place. Agent recipient
search is separate.

In **All Chats**, use **Contacts** to list or search Telegram contacts and open a private conversation. With the search field empty, use **Browse by letter** and pick an initial to jump directly to that section of the contact list. In a private chat, **Chat details → Profile photos** shows available profile photos with navigation to older photos. In a group or channel, use **Chat photos** to browse past chat photos available to your account. In a private chat, **Contact** in **Chat details** lets you add, rename, or remove the contact.
For a saved contact, **Contact profile** shows the private note below the bio.
Use **Contact → Private contact note** in **Chat details** to edit it or save
an empty note to clear it. BB follows the length limit reported by Telegram.
Use **Contact → Personal contact photo** to choose or remove a profile photo
for that contact that only you see. Review the preview before saving.
With **Contact → Suggest a profile photo**, choose and review a photo before
sending it to the contact. Open an incoming suggestion to preview it and
confirm using it as your own profile photo.
Under **Contact → Suggest a birthday**, enter a day and month and review the
recipient and date before sending. An incoming birthday suggestion has a
separate action to save it to an empty profile birthday field.
With the search field empty, **Contact birthdays** shows dates Telegram
reports for current contacts. The section updates while it is open. Select
a contact to open their private conversation.

In **All Chats**, focus the empty **Search Telegram chats** field to see
frequent contacts and recently opened search results. Telegram supplies the
order of frequent contacts. Select a chat to reopen it, use its remove
button to remove one entry, or choose **Clear recent chats** to clear the
list after confirmation. Press **Escape** to return to the regular chat list.

In a channel’s **Chat details**, **Message channel** opens its linked
direct conversation for subscribers when available. You can read its
history and use the composer while Telegram permits free messages.
Administrators can use **Open channel inbox** in the same details panel
to browse correspondents and load each conversation’s history by page.
Use **Mark read** or **Mark unread** beside a conversation to change its
status in Telegram.
Use **Send channel reply** to send text to the selected correspondent, or
**Reply to message** to attach the response to a specific message. BB
keeps the draft if Telegram refuses or cannot confirm delivery.
To quote part of the message, select the passage before clicking **Reply to
message** or use **Choose quote** in the composer. Quotes work with text and
media replies, including albums. Click a reply’s quote to open the original
in its conversation and highlight the passage if it still matches. Use
**Back to channel conversation** or **Escape** to return to the draft.
In the inbox composer, use **Format message** or the usual formatting
shortcuts to style a reply, file caption, or shared album caption. Preview
the result before sending and use **⌘K** or **Ctrl+K** to add a link.
Administrators with moderation rights can use **Review channel ban** in
a conversation to ban or unban the correspondent in the linked channel.
The confirmation names both the correspondent and the channel.

Use **Public groups** or **Public channels** in **All Chats** to find
public Telegram communities by name or username. Paste a public Telegram
link to look it up directly. **Public channels** shows Telegram recommendations
when the field is empty. **Open TGStat catalog** opens a separate catalog
page without passing the BB search terms. Telegram determines access
when you open a result.

In **All Chats**, use **Messages** for global search across your chats or
**Public posts** for Telegram's free public channel search, including hashtags
and cashtags. An empty query shows recent tags. Type `#` or `$` and the first
characters to narrow the suggestions. Select a tag to run that search, or use
the remove button to delete it from recent searches. For an empty query or
a lone `#` or `$`, the history controls can clear each tag type separately
after confirmation. Select a result to open the message and its context,
including forum topics. **Back to search results** or **Escape** in the
message context returns to the same result, keeping the loaded pages and
scroll position. **Open containing topic** opens the forum topic from the
context when available. Public post search
requires a TDLib version that supports it and uses no Telegram Stars.
When Telegram deletes a loaded result, it drops out of the search without
another request. Local copies appear with a label in nearby history.
In **Messages** or **Media**, open **Filter by date** and enter a start or end
date. Both dates are inclusive and use your browser's local calendar.
The date range stays active as you load more results.
Use **Filter by chat** in either view to limit results to private chats,
groups, or channels and to choose the main list, the archive, or both.
From the global search field, **Enter** runs a public post search or opens
the first available result. **Up/Down** moves through results and paging
controls, and **Escape** returns to the search field.

Use the search icon in a conversation to find older matches on Telegram. Opening a result centers that message in the context view. Scroll toward either end of the context view to load earlier or newer messages while keeping the current position. The buttons at each end also load the next page and retry a failed request. In a group or forum topic, select a message author to search their messages and optionally narrow the results by text or type. **Filter by date** combines a local-calendar period with these search filters. **Jump to date** opens the nearest message on or before the selected local calendar date, with nearby messages for context. In that view, load earlier or newer messages without losing your place. Copy a
message reference directly from the conversation, a forum topic, or search. In
supported groups and channels, the link button copies a Telegram message URL
for an exact agent read request.
The **@** badge counts unread mentions and replies. Select **@** in the chat header to browse them. Conversation and topic search also offer **Mentions and replies** and **Unread mentions and replies** filters. Opening the list does not mark mentions as read. The heart badge opens messages with unread reactions. The same filter is available in conversation and topic search. Use **Mark all mentions and replies read** or **Mark all reactions read** to clear that activity in the current chat or topic.

Use **All pinned messages** on the chat’s pinned message banner, or **Pinned topic messages** inside a forum topic, to browse all pins and open their context.

From **Chat details**, open shared photos and videos, files, links, audio, or voice and video notes. Switch categories inside the shared-items view to browse without entering a search phrase. Search loads up to 40 matches at a time. Use **Load more matches** to continue. Closing the search returns
to the open conversation and its draft.

**Send when online** is available in private chats when Telegram shares the recipient’s exact online status. In chats and forum topics, use **Send options** for silent and scheduled text messages. The schedule inside a topic only contains that topic’s messages. Telegram Premium accounts can set a repeat interval for a scheduled text message. Rescheduling an existing message keeps its content, formatting and repeat interval. BB refreshes the queue if the message changed since you opened the reschedule form. Use **Reschedule** or **Send now** on an existing scheduled message. **Edit scheduled text** or **Edit scheduled caption** saves content changes in the queue while keeping the existing send time. Telegram applies the change to messages scheduled together with it.

If a draft exceeds Telegram's message limit, choose **Send as multiple messages**
in a chat, forum topic or channel inbox conversation, or **Send as text file**
to send the full UTF-8 draft as `message.txt` where documents are allowed.
BB sends message parts in order and leaves any unconfirmed portion in the
composer. Within the same BB session, reopening the panel keeps the send
blocked while delivery is pending or unconfirmed. Check the conversation and
choose **Allow retry** before sending an unconfirmed draft again.
Channel inbox drafts stay available while you close and reopen Chat details
in the same BB session. Selecting a bot command in a formatted message
sends it in the selected inbox conversation and preserves your draft.

In a forum topic, use **Use Telegram draft** to load its text draft with supported styles, links, and link preview options. **Save draft to Telegram** and **Clear Telegram draft** apply to that topic on your other Telegram devices. BB checks the latest remote draft before writing. If the topic draft changed on another device, **Review newer Telegram draft** shows that version before you choose which text to use.

In chats and forum topics, select text in a message or caption and click its reply button to quote it directly. For a shared album caption, use the reply button for the item that carries it. You can also use **Reply → Choose quote** to select a passage from a text message or a caption on a photo, video, GIF, audio file, document, or voice note. Press **⌘/Ctrl+Enter** to apply the current selection or **Escape** to close the quote picker and keep the reply. The quoted passage appears in the reply preview. In chats, forum topics, and channel discussions, **Shift+Enter** inserts a new line and **Enter** sends. In chats and forum topics, use **Format message** and select text to apply bold, italic, underline, strikethrough, monospace, quote block, or spoiler formatting before sending. BB keeps formatting in the local composer. Pasting rich text preserves supported styles and HTTP(S) links when the clipboard markup matches its plain text. Select text in a chat or topic draft, or when editing a sent message or caption, and press **⌘/Ctrl+K** or use **Add or edit link** to attach an HTTP(S) URL to that text. With text selected in a draft or message editor, use **⌘/Ctrl+B**, **I**, or **U** for bold, italic, or underline. Use **⌘/Ctrl+Shift+M** for monospace and **⌘/Ctrl+Shift+N** to clear formatting in the selection. Use **⌘/Ctrl+Shift+.** for a quote block. Choose **Collapsible quote** in the formatting menu to start the quote collapsed. **Show quote** expands it without revealing any nested spoilers. When editing a sent text message with those styles, the editor previews which formatting will be preserved. Use **Aa** in the edit form to apply or clear styles, including edits that change formatting alone. Text messages show link cards supplied by Telegram. When Telegram supplies a small cover, BB loads it as the card scrolls into view. Open the photo to load a larger version when available. For a link preview album, use the slide controls to browse available photos and play individual videos. When composing in a chat or forum topic, select **Include Telegram link preview** to attach a card to a message with an HTTP(S) link, then choose whether the card appears above or below the text. If the draft contains several links, select the one to preview. Edits to messages and captions preserve existing HTTP(S) links on custom text labels and adjust their positions when the text changes. BB checks the original link targets before saving an edit. Text edits keep the existing link card when its original URL remains in the message, including an unchanged bare domain recognized by Telegram. In the editor, select **Remove link preview** to remove just the card.

Drop a file onto an open chat or forum topic to prepare an attachment. BB uses the available photo, video, or document option. Drop two to ten supported photos or videos to open the album editor, then review the order and caption before sending. Review single attachments and send them from the composer. Use **Retry send** on a failed message when Telegram permits retransmission with the same sender, reply and payment terms. For streamed documents and videos, BB shows the transfer into BB and then the upload to Telegram when TDLib provides file progress. **Cancel upload** remains available while BB is preparing the file for Telegram.

Before sending a single photo or a video attachment in a chat or topic, use the attachment preview to hide the media under a spoiler or show its caption above it. The GIF picker offers the same controls and a formatted caption field for saved GIFs and search results with an animation file. Sending a search result without edits uses Telegram’s original inline result. Photo previews load from TDLib when they enter the visible part of the conversation. Clicking the preview loads a larger version when available. Use **Zoom in**, **Zoom out** and **Fit** in the photo viewer. **Save photo** downloads the largest eligible image when Telegram allows saving. BB keeps the caption above or below the media as set in Telegram. Photos under a spoiler load when you select **Show photo spoiler**. For a video or GIF under a spoiler, reveal it before playback or download. The conversation preserves bold, italic, underline, strikethrough and monospace formatting in messages and captions. BB hides spoilers in chat previews and quotes. Select **Show spoiler** in the message to reveal it.
Previews are limited to JPEG, PNG or WebP files of up to 512 KiB. Files and
self-destructing media are outside this preview feature.
Use **Download** on a document, video, audio file, animation, or voice or video note
to save it. BB shows the file size reported by TDLib and marks estimates with ≈. Telegram's content protection and self-destruct settings limit which
files can be downloaded.

Select **Preview file** in the shared files inspector or open the preview
under an eligible chat attachment. The media viewer renders UTF-8 text up
to 128 KiB, including Markdown with headings, code, tables and task lists.
It shows TXT, LOG, CSV, TSV, JSON, YAML, XML, INI and TOML as plain text.
Markdown image descriptions appear as text and HTTP(S) links open when
selected. Use **Download** to save the original file.

In a private chat, **Chat details → Chat theme** lets you choose a Telegram emoji theme or return to the default. BB uses the selected theme’s dark accent in the conversation. Use **Chat background** to set a solid color or a photo for yourself, or reset the background. BB dims the color for readability.
Paste a Telegram wallpaper link into **Chat background** and choose **Preview wallpaper**. Choose **Apply wallpaper for me** to set the reviewed background for your account in that chat. BB supports photo wallpapers with blur, solid colors, two-color gradients with rotation, and static freeform gradients with three or four colors.
Pattern links support PNG and TGV geometry. The preview and conversation use the linked fill, intensity, and inversion. BB displays the pattern as a static mask.
Open a wallpaper link directly from a message to preview it in BB. From a group or channel, choose a private chat first. You can also paste the link into the chat search field to choose a destination. BB names the target in the preview and applies the wallpaper after confirmation.

In a group or channel, **Chat details → Group or channel information** shows its name and description. Members with Telegram’s permission to change chat information can edit them or select and preview a square-cropped photo before saving it. The photo editor also lets them remove the current photo.

In a supergroup, **Chat details → Slow mode** shows the delay between messages. Administrators with permission to restrict members can change it.

Channel posts show the author signature and view count when Telegram provides them. Administrators with permission to change channel info can manage signatures and sender profile links under **Chat details → Post signatures**. Hover over **edited** to see when a message was last edited. On an outgoing message in a group or forum topic, open the context menu and select **Who viewed this message** when available. This also works in search results and nearby messages. The dialog shows avatars and available read times without moving the history. Press **Escape** to return to the message. Telegram provides this list for recent messages in eligible groups. Select a reader’s name to open their profile while the read receipt is still available.

In a private chat, select the double checkmark on an outgoing message to see its read time when Telegram provides it.

When Telegram allows a chat to be reported, open **Chat details → Report chat**, confirm the target, and follow Telegram’s prompts for a reason and optional or required details. Use **Select messages → Report selected messages** from a conversation, forum topic, or its search results to report specific messages. BB checks that Telegram allows the entire selection to be reported. Select disappearing messages individually.

In a private chat, open **Chat details → Blocking** to check the current Telegram block status and confirm blocking or unblocking the user. Use **Hide stories from user** or **Show stories to user** to change the stories-only block.

In **Settings → Profile**, preview, set, or remove your main profile photo, or edit your first name, last name, plain-text bio, public username, or birthday. The birth year is optional. Change who can see your birthday in **Settings → Privacy**. Under **Profile photos**, browse previous photos and confirm before setting one as your main photo or deleting it from the history. Use **Check username** to see whether a new username is available. Use **QR code** beside a public username to display a scannable Telegram link for your profile, a contact, a group, or a channel. BB checks the current Telegram value before each save.
If Telegram shows a contact’s birthday, their profile marks it on the local
calendar day. The cake animates when reduced motion is disabled.

In **Profile photos** or **Chat photos**, choose **Play profile video** or
**Play chat profile video** when Telegram includes an animated avatar.
BB shows the still image first and streams the video on request. The video
loops muted, and moving to another photo closes the player.
Group and channel galleries show the current avatar even when the
conversation history has no visible photo-change message.
Use **Choose video avatar** in your profile settings or in editable group
or channel information. Choose a browser-playable MP4 or MOV up to 4 MB.
Set the start and end of a clip up to 10 seconds and seek inside the
selection to pick the cover. Then choose **Save video avatar**. When needed,
BB crops to the center square, removes audio and encodes H.264 locally
with FFmpeg. BB checks the prepared file, current avatar and editing
rights before sending the update to Telegram.

Open **QR code** next to a public Telegram username or an eligible invite link to choose a color and save a PNG. **Copy QR image** is available when the host browser supports copying images.

Open the context action on a custom emoji in message text or a caption to
review it as your profile status. Eligible Premium accounts can set a
duration, update it, or remove the currently selected status.

In **Settings → Profile → Personal channel**, choose an eligible channel and
confirm to show it on your Telegram profile. You can also remove it. Open a
channel linked by another user from **Chat details → Contact profile**.

In **Settings → Privacy**, choose a setting and open **Privacy exceptions**
to review its people and groups. Search for a target and select **Always
allow** or **Never allow**, or remove an existing exception. Confirm the
specific change. Custom rule combinations are shown read-only.
For **Group and channel invitations**, you can also allow invitations from
Telegram Premium users or remove that exception. Existing people and group
rules keep their priority when you add it.
Choose **Voice and video messages** to see who can send these messages in
private chats. Telegram Premium accounts can change the default audience
and add exceptions for people or group members.

In **Settings → Privacy**, choose **Profile photos** and open **Public
profile photo** to set or remove the fallback shown to people who cannot see
your main profile photo.

In **Settings → Privacy → Blocked users and chats**, browse your Telegram block list, open a conversation by selecting its name, or confirm unblocking. Choose **Hidden from stories** to manage the separate list for stories. In **Settings → Privacy**, inspect and change the default audience for phone number visibility and lookup, last seen, profile photos, bio, birthday, profile audio, links in forwarded messages, and invitations. Use **Read time in private chats** to control whether Telegram shares the time you read messages. People who can see your online status can still see read times. Existing exception rules are carried forward when the setting has a supported audience.

In **Settings → Privacy → Archive behavior**, choose which chats stay archived when new messages arrive. If Telegram enables automatic archiving for your account, BB can also archive and mute new chats from non-contacts.

In **Settings → Privacy → Who can start a private chat with me**, choose
**Everybody** or **My contacts and Premium users** when Telegram enables
editing for the account. The setting applies to new private conversations.

Use **Chat details → Clear history by date** in an eligible direct chat or
basic group. Pick a local calendar day or an inclusive date range and review
the dates and deletion scope before confirming. Eligible direct chats offer
deletion for both participants. Basic groups can offer deletion for your
account. Telegram can leave messages from the last 30 seconds in place.
After Telegram confirms the deletion, BB clears encrypted private-history
copies whose stored timestamps fall within the same period.

Channel administrators who can manage direct messages can open **Channel
inbox**, select a conversation, and choose **Clear history by date**. The
confirmation names the participant and the dates. BB reloads that conversation
after Telegram confirms the deletion.
Choose **Clear all messages** to clear the entire selected conversation.
Once Telegram confirms the deletion, BB returns to the inbox and refreshes its list.
Use the trash icon on an individual message to check its deletion permissions
and confirm **Delete for everyone** when Telegram allows it.
Use the pin icon to pin or unpin a message in that conversation. You can also
unpin from the **Pinned messages** search results.
With an unfiltered **Pinned messages** search, choose **Unpin all messages**
and confirm the named conversation.
New messages appear in the open conversation as Telegram delivers them.
The inbox follows new messages when you are at the bottom and preserves
your place when you have scrolled up.
Edits to loaded messages and deletions from Telegram appear in the open
conversation. If a deleted message was the reply target, BB keeps the draft
text and clears the target.
Incoming messages are marked read as they become visible in the open inbox
conversation. The inbox badge uses the remaining unread count from Telegram.
An inbox conversation with unread messages opens at the last read message, or
at the first unread message when the read boundary is unavailable. Scroll to
either edge to continue loading history from that point.
Use **Jump to latest** in a chat or **Jump to latest topic message** in a
forum topic to go directly to the newest page. A failed request leaves the
current page and reading position available for a retry.
The inbox list updates its order and unread badges as Telegram reports changes.
Use **Edit message** to revise your own text replies. If the original changed
on another device while the editor was open, BB keeps your edit draft for review.
Use **Edit caption** on your editable media and files to revise or remove
the caption without replacing the attachment.
Use **Attach file** to send a document or supported media. **Send as** offers
the detected media type and **Document** for JPEG, PNG, WebP, MP4, MOV, MP3,
M4A and GIF files. Add a caption or reply to an earlier message if needed.
BB shows upload progress and provides cancellation before dispatch.
Select two to ten files together to send an album. Photos and videos can
share an album, and compatible audio files form an audio album. Select
**Document album** to send the original files. The inbox groups album
members in history and displays a single shared caption once.
Choose **Voice note** to record from the microphone or import an Ogg, WebM,
M4A or MP4 voice file. Preview or trim the recording before selecting
**Send voice note**. A selected reply target carries over to the voice note.
Use **Transcribe locally** on an eligible voice note in the history.
Choose **Video note** to record a circular video message with sound or import
a WebM or MP4 clip up to 8 MiB. Review the preview and choose **Send video
note**. BB uses up to the first minute of the clip and keeps the reply target.
Open **Stickers** for recent and favorite stickers, sticker search and
installed packs. Open **Saved GIFs** to send an item from your collection
with an optional caption or spoiler. Select the item and press the send
button. The inbox keeps your text draft and sends to the selected reply.
To manage a saved item from history, open **Sticker favorites** or
**Saved GIFs collection** on the message.
Use **Add reaction** on a message in an inbox conversation or its search
results. Select an active reaction to remove it. Counts update in the
conversation as Telegram reports changes. When Telegram exposes the people
who reacted, open **Who reacted** or press **Shift+F10** on a reaction for
its filtered list. Select a person to open their profile.
Use **Forward message** in an inbox conversation or its search results,
or **Forward album** below a complete album. To forward several messages at
once, use **Select messages** in history or search, pick up to 100 messages
from that conversation, and open **Forward selected messages**. Choose the
destination chat and forum topic when offered, then confirm the forward.
Telegram controls which messages can be forwarded and whether the sender
name can be hidden.
In the same selection mode, use **Copy selected text** to copy text and
captions in the order they appear in the conversation. BB masks spoilers
and refuses the selection if it contains protected content.
To delete several messages in the selected inbox conversation, use
**Review selected deletion**. BB shows **Delete selected for everyone**
when Telegram allows deletion of every selected message.
To save files from the selected inbox conversation or its search results,
select messages with attachments and choose **Save attachments**. BB
downloads a TAR with the original files and an index that marks
unavailable attachments.
Use **Search conversation** or **⌘/Ctrl+F** to find text within the selected
channel inbox conversation. Escape returns from search to the conversation,
then to the inbox list and its opener in **Chat details**. Choose a message
type to find media, links, or pinned messages
with or without search text. Use **Filter by date** to narrow the matches, or **Jump to date**
to open the last message on or before a local calendar day. Open **Show nearby
messages** on a result to see its context, or select a reply’s quote to
open its original. **Back to results** or **Escape** returns to the same
result and scroll position. Scroll or use **Load earlier messages** and
**Load newer messages** to continue from the selected message.

In **Settings → Privacy**, **Show 18+ Content** shows the Telegram account's
current sensitive content preference. Changing it applies to all your Telegram
devices when Telegram allows the account to edit it. When Telegram returns
a reason that prevents access to a message, BB shows the reason in that
message's place. BB hides Telegram's 18+ media until the account preference
allows it. When Telegram requires age verification, the switch is disabled.
Use **Verify age in BB** to review and open the verification Mini App supplied
by Telegram. When the app reports completion, BB checks the account status
with Telegram and closes the app if Telegram confirms. You can also close
it manually to refresh the switch. If the Mini App
requires device access unavailable in BB, use **Verify age in Telegram** and
select **Check verification status** when you return.
While a message is hidden by the account preference or age verification,
agent search skips it and agent history withholds its content. BB also
withholds its transcript, translation and map preview.

In **Settings → Privacy → Auto-delete in new chats**, set the default Telegram message timer from 1 to 365 days or enter 0 to turn it off. Confirm the change before saving. In **Chat details → Auto-delete messages**, view or change the timer for an individual chat. Telegram controls who can edit it. In a direct chat header, BB shows online or last-seen information as provided by Telegram. TDLib receives open and close events for visible personal chats, groups, and channels so BB can receive their live updates. In an open group, the header shows the online member count when Telegram supplies it. The chat and topic headers show incoming typing, recording, and upload activity while Telegram reports it, including the upload percentage when available. Manual text entry sends a typing indicator that stops on blur, send, or inactivity. Voice and video note recording report their status while the recorder is running. Chat and forum histories group messages by local calendar date. Select a date divider in a chat or forum topic to open **Jump to date** with that day prefilled. Timer changes appear as service notices in the conversation, along with events such as renamed chats, changed chat photos, and closed forum topics. Select **Message pinned** in the timeline to open the referenced message when it is available.

Use **Notifications** in the Telegram sidebar to see up to 30 recent
message notices received while the panel is open. Notices stay in the
list after the banner times out. **Open message** opens the original chat
or forum topic. **Mark read** marks through the selected message in its
chat or topic without opening it. **Mark listed as read** marks through
the newest eligible notice shown for each chat or topic. Newer messages
retain their unread status. Channel inbox topics use the read controls
in the channel inbox. Dismissing notices changes only this list in BB.
Previews follow Telegram's notification settings.
If a push notice arrives before the full message, BB lists it without a
preview. **Open message** and **Mark read** appear once Telegram supplies
the message and its conversation. Until then, bulk marking skips the notice.
Edits and changes to preview visibility update the existing notice. When
Telegram confirms permanent deletion or advances the read position, BB
removes the corresponding notices.

With the browser's notification permission granted, Telegram messages raise one system
notification from whichever BB page is open, not only Telegram, whether or not BB has
focus. With several BB windows exactly one of them shows it: the BB desktop app first, another
window 400 ms later if no desktop window took it, and the next one if a window cannot show
notifications. Messages in a conversation, forum topic or embedded Telegram tile that is
open, visible and focused stay quiet, and a notification Telegram marks as silent is shown
without sound. Clicking it opens the message in BB. A saved Telegram session connects when
the BB server starts, so no one has to open the Telegram page first; a failed start is tried
again after 2, 5 and 10 seconds, and a signed-out session is closed. Use
**Enable system notifications** in the Telegram notification center if BB asks for
permission.

Without that permission, or where the browser has no notifications, unread messages stay
in the notification stack at the top left while the Telegram page is open. Expand the
stack to see earlier messages. Select a card to open the exact message, use **Mark read**
to clear it after Telegram confirms, or hide the card while keeping the entry in the
notification center.

In **Settings → Notification defaults**, set mute, notification sound, message previews, pinned-message notifications, and mention notifications separately for private chats, groups, and channels. For private chats, the same panel also controls whose stories trigger notifications, whether to show their author, and which sound to play. Per-chat overrides take precedence. Open **Notification exceptions** to list chats with overrides for new-message notifications or sound and edit their settings. BB announces new incoming messages reported by TDLib and respects Telegram’s preview setting. When Telegram removes a notification, for example after the message is read on another device, BB dismisses the matching notice immediately. Select **Open message** on a notice to open its conversation and message context, including forum topics. Open **Saved notification sounds** to preview a sound, add a short MP3 (up to 300 KiB), or remove a saved sound from your Telegram account. Use **Reaction and poll notifications** to choose whose reactions and votes trigger notifications, whether to show previews, and which sound to play.

In **Settings → Active devices**, see the current BB session and other Telegram devices. BB also shows an in-app notice for new sign-ins awaiting confirmation. Choose **Review devices** on the notice to go directly to the device list. A sign-in awaiting confirmation shows its time and approximate location when supplied by Telegram. Choose **Review sign-in** to confirm a device you recognize, or **Terminate session** to sign it out. You can also sign out all other sessions. Under **Inactive sessions**, set the number of idle days after which Telegram signs out a device.

In **Settings → Calls**, use **Accept incoming calls in BB** to control
where Telegram routes incoming calls. The setting applies to the current BB
session. Other devices keep their own settings.

On an Apple Silicon Mac with the NTgCalls runtime, use **Start voice call** or
**Start video call** in a direct chat. The call card shows the other participant,
your camera preview and controls for the camera, microphone and hang-up. Choose
**Answer without camera** to see the other participant with your camera off.
Allow microphone access for BB on macOS and grant camera access in the browser
showing Telegram. Keep the Telegram page open for incoming call controls and
camera capture. BB sends camera frames up to 1280×720 at 24 fps and displays
recent video frames in memory for the active call. The devices and Telegram's
network adaptation determine the delivered resolution and frame rate.

To install the optional call runtime on macOS 14 or later with `uv`, use
Python 3.13 and the pinned arm64 wheels:

```sh
call_runtime="$HOME/Library/Application Support/Makosh/telegram-calls"
uv venv --python 3.13 "$call_runtime"
printf '%s\n' 'ntgcalls==3.0.7 --hash=sha256:042f613a2d16fe3bb3b0f7c57067145f70d2396eebeeb42dbf71cd17133600b1' \
  'pillow==13.0.0 --hash=sha256:f11a3c1358bb3c68012a7b1f41b223c3db9f7bfde90b481df028cfe1c3363313' |
  uv pip install --python "$call_runtime/bin/python" --no-deps --require-hashes -r -
```

Reconnect Telegram in BB after installing the runtime. Set
`MAKOSH_TELEGRAM_CALLS_PYTHON` to an absolute interpreter path if the runtime
is installed in another directory on the BB server.

Open **Settings** from the Telegram sidebar to browse or search across the
Telegram settings page. Under **Interface**, choose the Telegram interface
language and the default translation language. A language selected for an
individual message or conversation overrides that default. Under
**Notifications → On this device**, review or request the browser's system
notification permission. Each browser or BB client keeps its own permission.

### Performance counters

The plugin setting **Telegram performance counters** (off by default) collects timings only:
chat switches in the panel (click to React commit, commit to the second animation frame),
RPC handlers, TDLib requests and the Python bridge. `bb telegram perf` prints count, median,
p95, maximum and sum per stage in milliseconds (bytes for `bridge.node.bytes`; `--json` for
JSON, `--reset` to clear). Median and p95 are the upper edge of a histogram bucket, at most 5%
above the real value for times. TDLib requests that timed out or were cancelled are counted per
method and left out of the durations. A chat switch that took over 10 seconds, or during which
the window was hidden before the frame, is not recorded. The report holds stage and
method names with numbers, never message text, chat titles or IDs. Counters live in memory and
are cleared when the plugin restarts.

### Recent messages and chat archives

After BB confirms the account, Telegram can display a saved first page of up
to 40 chats per list and recently opened conversations while it requests fresh
data. The cache holds up to 200 recent messages per chat, including its forum
topics, within a shared 64 MiB limit by default. Opening a chat for the first
time still requires TDLib. If the connection drops, saved pages remain readable
while BB and the authorized TDLib session are running. A cached preview never
marks messages read. An outdated unread position can require a fresh page.

Pressing the main mouse button on a chat can start reading its local copy.
Only the click opens the conversation and starts the Telegram refresh.
When you return to a recently opened chat, BB can show the latest screenful
from memory using the measured height of the conversation pane and its rows.
Scroll up to reveal the rest of that page (up to 50 messages) while Telegram
checks for updates. On a cache miss, BB can display a screenful of text as
soon as Telegram replies, then add the rest of the page automatically.
The visible message stays in place as the page expands. Loading an earlier
page becomes available once the current page is displayed in full.

Under **Chat details → Chat settings**, turn on **Keep full history on this
device** for a chat. BB fetches available history in the background in small
pages, yields to open conversations, and resumes from committed progress.
BB checks for changes after reconnecting. Telegram edits and deletions apply
to the archive as well. Secret chats, protected or disappearing content,
one-view messages and unconfirmed save permissions are excluded. This setting
does not grant agents access or change private history retention.

**Download attachments too** opts in separately to downloading eligible photos
and downloadable files. The archive download budget starts at 512 MiB per
account. Originals use TDLib’s managed media cache and its cleanup policy.
The archive is not a permanent backup of the files. A skipped file may be
unavailable, protected, too large or previously cleared.

In **Settings → Media and storage → Local history**, check the message counts,
sync status, attachment queue and sizes, pause background work, set the limits
or clear recent messages. Sizes show encrypted payloads and tracked attachment
sizes. SQLite indexes and unused space in the database file are excluded.
The text of enabled and stopped archives sits outside the recent message limit.
Lowering the attachment budget restricts future downloads. Turning off an
archive stops backfill and keeps the saved messages. **Delete archive** needs
a separate confirmation and leaves Telegram messages and media cache intact.
Signing out clears this account’s local history. Disconnecting preserves it.

BB encrypts message content, saved list rows, page data and archive labels with
account-specific keys. The local database retains technical metadata such as
chat, topic and message IDs, cursors, counts, sizes and sync settings.

### Media cache

In the Telegram sidebar, open **Settings** to see media cache usage, save a
limit in MiB, or choose **Clear cache**. Set **Keep unused media (days)** to expire media by last access. Use 0 for no age limit. BB applies age-based cleanup when you save a new retention period and checks it hourly while connected. Expand **Cache by media type** to see the breakdown when TDLib provides it and clear an individual media type. Open **Largest chat caches** to see up to ten chats by cache size and clear the cache for one chat. To clear it directly from a conversation, open **Chat details → Media cache**. BB requests fresh disk statistics after cleanup and shows the size of any remaining files. BB checks the limit every minute
while Telegram is connected and asks TDLib to remove older cached media
first. Automatic cleanup waits for active video ranges, direct downloads
and the cache reads that load photo, avatar and sticker or GIF previews.
Previews requested during cleanup resume after it finishes.
An active download in Telegram's queue also defers cleanup. Paused queue
entries do not defer it. If manual cleanup overlaps a transfer, BB asks
you to retry after it finishes. Story photos and videos and the motion
part of Live Photos appear under Photos and Videos when TDLib reports
them. Wallpapers can be cleared separately.
Automatic cleanup gives recent files a short grace period. The
default limit is 512 MiB. Clearing cached media preserves the session and
message history. Photos and avatars continue to load when they enter view.

In **Settings → Automatic media downloads**, set independent per-file limits
for private chats, groups, and channels. Each has separate limits in MiB for
photos, videos and GIFs, and documents and audio. A zero limit disables automatic
downloads for that media type and chat type. All limits are zero by default, and thumbnails continue
to load as before. These preferences apply to this BB profile. Originals use
the same TDLib cache and count toward its cleanup limit.
In **Chat details → Automatic media downloads**, choose whether a specific chat
uses the defaults for its chat type, disables automatic downloads, or uses its
own limits. Chat exceptions apply to the signed-in Telegram account in BB and
also cover that chat's forum topics.

In **Settings → Automatic playback**, set separate size limits for videos,
GIFs, and round video messages in private chats, groups, and channels. Visible
media starts muted and pauses when it leaves view or the BB tab is hidden.
Use **Play with sound** to take control of a video or round video message.
Muted previews of round video messages leave their playback status unchanged.
In **Chat details → Automatic playback**, a chat can use its chat type's
defaults, turn automatic playback off, or set its own limits. These
exceptions are saved per Telegram account and also apply in forum topics.

In the details of a private chat or Saved Messages, choose **Show profile music** to load the profile's track list. BB opens a player on request for supported audio with an exact file size. The list respects Telegram's profile visibility. You can manage your own tracks in **Settings → Profile** or in Saved Messages. Move tracks up or down, or remove a track after confirming. For shareable audio in a chat, choose **Add to profile music** and confirm the track to add it to your profile. In the account export, **Include profile music** adds a track index, and enabling attachments includes available audio files. The export date range applies to chat messages.

Open **Telegram proxy** in Settings or while connecting to add and edit SOCKS5, HTTP or MTProto proxies, test the Telegram connection, enable a proxy, or return to a direct connection. New proxies are saved disabled until you enable them.

Open **Network usage** in the same settings to see how much data the BB plugin has sent and received since TDLib started collecting statistics. The breakdown uses the file and connection types reported by TDLib. Use **Reset network statistics** to clear the counters after confirmation.

Drag a chat from the list to a Telegram folder in the sidebar to add it. You can also manage folder membership from **Chat details**. Use **Edit this folder** beside the current folder’s name to open its settings directly. The **Folders** button in the sidebar opens the general folder manager. If the name, rules, icon, or color changed on another device while you were editing, BB asks you to reload the folder before saving.

Use **Search Telegram settings** to find sections by name or topic. Clear the search to see all settings again. Open **Keyboard shortcuts** there for the navigation, composer, formatting, and media shortcuts. Press **?** outside text fields and dialogs to open the same reference, and **Escape** to return to where you were.

Use **Settings → Unread counter** to choose whether the sidebar counts unread chats or messages and whether to include muted chats. BB displays the totals reported by TDLib for the main list, Archive, and folders where those totals are available.

In **Chat details → Export chat history**, select JSON or HTML and choose whether to include downloadable attachments in a TAR archive. **From date** and **Through date** limit the export by local calendar dates, including both selected days. Leave either boundary empty to export through the available history on that side. Export lists messages newest first, omits protected message contents, and marks attachments that could not be downloaded. Use **Settings → Export account chats** to export the main list and Archive in one TAR, with an index linking to each chat’s history. The index counts chats omitted for content protection.
For a supergroup upgraded from a basic group, the export also includes
accessible history before the upgrade. JSON records the source chat ID on
earlier messages. Attachments from the two histories use separate names.


BB checks the last-read position in Telegram when opening a chat or topic,
even if the sidebar unread count or latest message is missing. If the first
page contains only older messages while Telegram reports newer ones, BB
requests a page on the unread side of the same position. If the last-read
message was deleted, BB prefers the first unread incoming message on the
loaded page and falls back to the nearest available row.
A chat or topic with no previous reads opens at its first unread message in
the earliest loaded page. Scroll down to load more recent history. BB sends
read receipts as incoming messages enter the visible conversation in the
foreground.
**Mark read** and **Mark unread** in **Chat details** sync the read
state with Telegram. A manual unread mark stays in place during the current
visit. With focus in the conversation, use **Alt+Shift+I** or **Ctrl+\\** for Chat details and **Alt+Shift+F** for conversation search. Use **Ctrl+J** in the plugin to switch to Contacts and focus its search. These shortcuts leave text inputs and open dialogs alone. Press **Escape** to close Chat details.
Use **Ctrl+]** on a chat row or in the current conversation to preview the latest page of messages without marking the chat read. **Close preview** returns to where you were. Choose **Open chat** to move into that conversation.
A live history refresh fetches at most two extra pages to reconnect with what you are reading. If more pages are missing, your current place stays visible while you are reading earlier messages. Use **Jump to latest** to open the new messages, then scroll up to load the remaining pages.

With focus in the plugin, **⌘F** or **Ctrl+F** focuses search in the chat list, conversation, or forum topic where you are working. In shared media, pinned messages, or an activity filter, the shortcut opens search across the conversation. With a Cyrillic keyboard layout, the same shortcut works on the physical F key. In a forum’s topic list, **⌘F**, **Ctrl+F** and **Alt+Shift+F** focus **Find a topic**. Press **Down** from that field to enter the results, then use **Up/Down** or **Home/End** to focus a topic. **Enter** opens it. **Escape** on a result returns to **Find a topic**. In an open forum topic, **Alt+Shift+F** searches only its messages. In message search, press **Down** in the search field to reach the first match. Use **Up/Down** or **Home/End** between loaded matches with **Show nearby messages** available. **Enter** opens the match in context. **Escape** returns from that context to the same result, from the result to the search field, and from the search field to the conversation or topic. From the conversation outside the composer, **Escape** returns to the chat list and keeps unsent drafts. In a forum, press **Escape** from the topic history or its **Back to topics** button to return to the topic list. From the topic list’s search field, **Escape** returns to the group conversation. In the composer, press **Escape** to cancel the current reply and keep the draft. With an empty composer, press **Up** to edit your latest editable message in the current conversation or topic. In a conversation, open the caption editor of an eligible sent photo, choose a replacement, and select **Replace photo and keep caption**. This also works in forum topics and in the scheduled queue, where the original schedule is kept. The same editor can replace a document with a file or a video with an MP4 or MOV. Those replacements use the regular upload size limits and preserve the caption. The editor shows upload progress and allows cancellation before TDLib starts the edit. With focus in the edit field, use **⌘/Ctrl+Enter** to save changes or **Escape** to cancel. These shortcuts also work when editing a formatted message. In a new formatted message, **⌘/Ctrl+Enter** sends it and **Enter** inserts a line break.

Press **Down** in the chat-list search field to focus the first result. Use **Up/Down** to move among chats, contacts, or message results, **Home/End** to focus the first or last loaded result, **Enter** to open the focused result, and **Escape** to return to search. Use **Alt+Up/Down** or **⌘/Ctrl+Page Up/Page Down** to move between chats in the current list. **⌘/Ctrl+Alt+Home/End** opens the first or last loaded chat in that list, respecting its current filter. Use **⌘/Ctrl+Shift+Up/Down** to move through **All chats** and the expanded Telegram folders in sidebar order. **Ctrl+1–8** opens the corresponding pinned chat in the active list, in Telegram order. In **Chat details**, use **Show pinned chat position** to move a pinned chat up or down in the current list. BB reloads the order from Telegram before applying a move. **Ctrl+0** opens Saved Messages and **Ctrl+9** opens Archive. These shortcuts apply outside text fields and dialogs. With focus in the folder tree, use **Up/Down** or **Home/End** to move between buttons, **Right** to expand a branch or enter its children, and **Left** to collapse it or move to its parent. After switching by shortcut, focus moves to the selected folder or the Archive or Saved Messages heading, including in the narrow layout. Returning from a conversation restores focus to its chat row when available.

Swipe left over a message on a trackpad or touchscreen to prepare a reply
in the current chat or forum topic. The composer takes focus so you can write
the reply. Vertical scrolling, text selection and media controls keep their
own gestures. Double-click a message margin to prepare a reply in a chat or
forum topic. In **Telegram settings → Chat gestures**, change the action to
**Quick reaction** or **Do nothing**. The choice is saved in the current
browser. Double-click text to select it as usual.

Pressing the main mouse button on a chat in the list opens it at once and
releasing confirms it. Until the release nothing is marked as read. Moving the
pointer off the row or starting to drag it returns the chat that was open
before. While the open chat holds work that leaving it would lose (an open
composer panel or recording, a poll draft, a message selection, anything typed
besides the message draft, a voice or video being played with sound), a press changes nothing and the click opens the
chat. Turn this off in **Chat gestures** to open chats on click. Touch, pen,
keyboard and narrow layouts, where the conversation replaces the list, always
open on click.

With focus in the composer or history, use **Ctrl+Up/Down** to choose the
message to reply to. **Up** starts at the latest eligible loaded message and
continues backwards. **Down** moves forward and clears the reply after the
last loaded target. BB keeps the draft. On Mac, **⌘+Up/Down** also works from
the history or an empty composer. A composer with text keeps its normal
**⌘+Up/Down** caret behavior.

BB keeps an encrypted local record of incoming messages it has received in
ordinary private chats. When Telegram reports deletion, BB leaves the message
in the conversation with a local-retention label. For a supported incoming
one-view photo or MP4/WebM video up to 32 MiB, choose **View and save** in the
conversation. BB saves an encrypted copy on this Mac and marks the media viewed
in Telegram. Use **Open saved photo** or **Open saved video** after it expires.
The copies survive **Clear cache**. Other disappearing or protected media keep a
placeholder. Signing out removes the local records and their saved media.

Open **Agents** in the Telegram sidebar to manage optional reviews of
owner-authored text and message sending. Sending always requires its own
BB dialog. Turning off a permission cancels requests still awaiting approval.
It cannot recall a message already submitted to Telegram.

A BB thread can have one pending Telegram approval at a time across both
tools.

Use **Attach photo** to choose a JPEG of up to 64 MiB and add a caption. BB
resizes and compresses the photo locally to fit 512 KiB and 1600 × 1600 pixels.
The composer previews the result before sending. Use **Attach document** to
preserve the original file. To send a photo as a reply, select **Reply** on the message before attaching it.

Use the trash button next to a sent or received message to see which
deletion options Telegram allows for that message. Select **Delete for me**
or **Delete for everyone** to apply the chosen option.

Use the pin button next to a message to pin or unpin it in the chat. The default
pin action is silent. Choose **Pin and notify** in a group or forum topic, or
**Pin for me** in a direct chat. Telegram checks your permission to manage the pin.

Use **New topic** or **Topic settings** to create, rename, close, reopen, pin or unpin a forum topic when Telegram grants that permission. When creating a topic, choose one of Telegram’s six icon colors or keep the default. The topic list shows unread message, mention, and reaction counts reported by Telegram. It also shows the latest message preview and time when available. Use the checkmark next to an unread topic to mark its messages as read. In the General topic, **Hide General topic** and **Show General topic** change its visibility. To delete another topic and its messages for everyone, use **Delete topic** and confirm with the exact topic name. Use **Copy Telegram topic link** to copy a direct link to an open topic. Paste the link into **All Chats** search to open that topic in BB.

Use **Mark all topics as read** in the unfiltered topic list to mark unread messages across the forum, including topics on later pages.

In bot chats with topics, **Topic settings** offers rename and pin. **New
topic** and **Delete topic** appear when the bot allows users to create and
delete topics. Deleting a topic requires its exact current name.

In a pinned forum or bot topic, select **Show pinned topic order**, then
**Move topic up** or **Move topic down**. If another client changes the order,
BB shows the updated position for review before you move the topic again.

Scrolling back to the latest messages clears the saved **Resume reading** position for that chat or topic.

When TDLib reports a forum group or a bot with topics, **Topics** shows recent topics and searches
them by name. Use **Load more topics** to continue through the list or search results. Open a topic to see live updates and scroll up to load older messages. **Back to topics** restores the list position and focuses the topic you opened. Use **Send to topic**
to post text or an attached document directly. **Copy topic reference** copies the arguments
`recipientId` and `forumTopicId` for an agent draft. The approval form shows
the name and ID of the selected forum or bot topic. BB checks the destination
and reviewed reply again before sending, and requires a new approval if the
topic was closed, hidden or renamed. Use **Reply** on a message to reply inside the topic, or copy its individual reference for an agent read request. For an agent read request, use
the same IDs as `chatId` and `forumTopicId`. BB lists eligible messages
from all senders in that topic through `makosh_telegram_read_history` after
you enable AI read access in the group's properties. Pass the same topic ID
and dates when following the `before` cursor, including after an empty page.
The agent can also find a topic by name with `makosh_telegram_find_topics`
using the ID of a group with AI read access. Follow `next` with the same
chat and query to find more topics.

Use **Add contacts to this chat** in **Chat details** when your account can
invite members. Select people across search results, review the list, and
confirm adding them. BB reports the outcome for each contact.

Open **Members** in **Chat details** to browse or search group and channel members where Telegram permits access. BB displays the role and any available member tag. In groups, use **Edit member tag** to change or remove a tag when Telegram grants permission. Choose **Administrators** from **Member list** to browse owners and administrators. In supergroups and channels, **Make administrator** and **Edit administrator rights** let you delegate available rights and save changes. **Remove administrator rights** returns an eligible administrator to ordinary membership after confirmation. **Banned members** shows blocked users and any ban expiration time where Telegram grants access, with search in supergroups and channels. Administrators with permission to restrict members can select **Ban**, choose a duration, and confirm the ban. To lift a ban, select **Unban** in **Banned members** and confirm. In supergroups, select **Restrict** beside a member to remove selected default permissions for a chosen duration. **Restricted users** shows individual restrictions and their expiration time. Administrators with the required rights can edit or lift restrictions there.

Use **Remove member** to end membership without a lasting ban when your
account has moderation rights. In supergroups, admins with the right to
delete messages can use **Delete member messages** to clear that member’s
messages for everyone. The two actions have separate confirmations. BB
checks the member’s current role and join date before applying the choice.

Use **My contacts** to find contacts who are members of the group or channel,
or **Bots** to browse its bots.

Supergroup and channel ban lists also show banned chats when Telegram returns
them as senders. A moderator can choose **Ban chat sender** beside an incoming
message sent as another chat. The confirmation names the sender and destination
chat. Use
**Unban** to remove a listed chat's ban in the current supergroup or channel.

In **Communities**, you can use an eligible bot you own as the first chat
in a new community, add it to an existing community, or submit it for
review when you lack chat-list rights. Bots already in another community
are excluded from the picker. Open a community you can edit to choose a
photo or video avatar. Review the video range and cover frame before
saving. Open **Community video avatar** and choose **Play community video
avatar** to watch the current animation.
Open **Search community messages** to find text or media across the
community’s viewable chats. Filter by date or media type and select a result
to open its message in the original chat or forum topic.
Changes received from Telegram refresh the community entry in the chat list
and the open community panel. If you lose access, the panel returns to the
community list.
Open a community to review and remove your own
supergroup, channel, or bot from it. Community administrators with chat-list
rights can also remove other chats after review.
For a chat that belongs to a community, eligible community moderators can use
**Review community unban** on a user or chat sender listed in **Banned members**.
Review the community name and select **Confirm community unban** to remove
any community ban on that sender. **Unban** applies to the current chat.
Telegram's public API currently exposes no separate list of
all accounts banned from the community.

Use **Invite links** in **Chat details** to list, copy, create, and revoke your own invite links when Telegram grants access. Select **QR code** beside a link to show it as a scannable invitation. Open **Members who joined** to see the people and join dates reported for that link. Choose **Revoked invitations** to browse disabled links or permanently delete one from the list after confirmation. A new link can expire, limit uses, or require approval. Use **Edit link** on a non-primary, non-subscription link you created to update its name, expiry, member limit, or approval rule. **Join requests** lists pending applicants and lets an authorized administrator approve or decline a request.

Open **Member permissions** in group **Chat details** to see default permissions or change them with the required Telegram administrator rights.

Open **Recent actions** in **Chat details** for the administrator journal in a supergroup or channel. Search or load more actions from the Telegram event log. In **Action categories**, select one or more categories and press **Find**. Available categories include messages, members, chat settings, invite links, topics, and subscriptions. Choose an **Administrator** to combine a person filter with the action category and text search. Settings changes show the new state when Telegram includes it, including content protection, history visibility, anti-spam, and slow mode. Use **Open message** on an edit, pin, or unpin event to open the message in context when it is still available. **Compare versions** shows both versions of an edit when Telegram supplies them and sharing is allowed. Formatted snapshots retain headings, emphasis, lists, code and tables. Use **View deleted formatted message** or **View recorded formatted message** to inspect a snapshot from a deletion, pin or unpin. Snapshot previews keep spoilers masked and display link labels as text.

Member events in **Recent actions** show the affected user or chat, changes to the member's status or tag, and who approved a join request when Telegram supplies those details. The journal distinguishes a voluntary departure, a removal, a ban and a restriction. It shows the expiry and any recorded change to the expiry. Short pages remain pageable until Telegram returns no older event IDs.
Open **Permission changes** on a member event to see the permissions that were granted or revoked when Telegram supplies comparable before and after settings.
Recent actions also compares previous and current titles, descriptions, usernames and timers, and lists changes to default member permissions.
Forum events distinguish when a topic was renamed, closed, reopened, hidden, shown, pinned, unpinned or deleted. Use **Open topic** to go to the current discussion when Telegram can still resolve it.
Invite events show the recorded name, expiry, member limit and approval mode when supplied, including both versions after an edit. The invite URL stays in **Invite links**.
Open **Compare reactions** to see the before and after lists of standard and custom emoji reactions and the limit per message.
Choose **View deleted text** to read text or captions provided by the administrator journal when sharing is allowed. Spoilers stay concealed. Poll closure events can open the poll in its original conversation or topic.
For an eligible deletion by Telegram's aggressive anti-spam filter, a group administrator can choose **Report false positive** and confirm sending the report to Telegram.

Select **Comments** under a channel post with a linked discussion to open replies, load older comments, or post a text comment when Telegram grants permission in the linked group.
Open **Discussion group** in channel **Chat details** to review the linked group, choose an eligible supergroup, or unlink it after confirmation. Telegram requires the discussion history to be visible to new members. Basic groups must be upgraded before they can be linked.
In a discussion supergroup, **Linked channel** shows the association and lets an administrator with pin permission unlink that channel after confirmation.
If Telegram requires visible history for a selected supergroup, BB can enable it after a separate confirmation. Confirm the link again after the history setting is saved.
Eligible basic groups can be upgraded from the discussion group picker after a separate confirmation. Telegram deactivates the original group. Review and confirm linking the new supergroup separately.
A basic group owner can also choose **Upgrade to supergroup** in the group's information panel, then open the new conversation from the result.
Opening the old group's information after a migration shows where it moved. BB can recover a migration that Telegram completed before the upgrade response was lost.
At the start of a migrated supergroup's history, **Open earlier group** opens the original conversation where pre-migration messages are stored.
The original conversation is read-only and offers **Open supergroup** after the latest message.
Use **Group sticker and emoji packs** in supergroup details to view, set or remove shared packs. Paste a Telegram pack link or enter its short name, then confirm the result. Custom emoji packs require the boost level reported by Telegram.
In a chat or forum topic composer, choose **Emoji packs**, pick an installed
Telegram emoji pack, and select an emoji to insert it at the cursor.
**Emoji packs** is also available when editing a sent message or caption
and in GIF captions, album captions and formatted message blocks. The
draft or edit keeps the custom emoji IDs when saved or sent.
In a chat or topic, use **Emoji packs → Discover emoji packs** to browse
trending packs or search by title or short name. Preview a result before
choosing **Install emoji pack**.
Select a custom emoji in a standard or formatted message or in a media
caption to open its pack in the current chat. Right-click or use Shift+F10
for emoji status actions.
In a chat or topic, use **Emoji packs → Manage emoji packs** to reorder,
archive, restore or remove sets from your account. Removal requires
confirmation.

In a group or its forum topic, open **Stickers** and select **Group sticker pack** to browse and send stickers from the assigned set.
Use **Group emoji** beside the message field to insert a custom emoji from the assigned pack at the cursor. The emoji is included when you save a Telegram draft or send a text message. The picker is also available when editing messages and media captions, including scheduled items. Editing the surrounding text preserves the custom emoji. The same formatting controls and picker work in captions for attachments, albums and saved GIFs. Telegram applies the account’s eligibility for each emoji.

Channels can always be browsed. The composer and agent recipient picker only
offer posting where TDLib reports channel ownership or administrator posting
rights. The server checks those rights again before sending.

### Live approval check

In a test BB profile, connect Telegram and enable agent sending from
**Agents**. In a new BB thread, ask the agent to call
`makosh_telegram_request_send` with `recipientQuery: "Saved Messages"` and a
unique synthetic message. Check the exact recipient and text in the BB form
before selecting **Confirm send**. Confirm
that the synthetic message appears exactly once in Saved Messages. To test
cancellation, use a different synthetic marker and cancel the form. The message must remain absent. Pending BB approval forms
expire after two minutes.

For a live read check, use an authorized test conversation and write two
synthetic messages with a shared marker from different accounts. Turn on
**Allow AI to search and read this chat** in Chat details. Ask the agent
to find that conversation by the marker within the selected dates and page
through its history. Both senders should appear and BB should show no
confirmation form. Disable chat access, repeat the read and deny the BB request to verify that
no messages are returned. Report only counters.

Use a group and a channel created for testing to check posting outside
Saved Messages. The local `createPrivateChatSpace` client RPC creates an
empty private group or channel from a title and a kind of `Group` or `Channel`.
The local `deleteOwnedChatSpace` client RPC permanently deletes a group or
channel and its history after checking its exact ID, title, kind and ownership.
Connect with an account that can post in both. In separate
requests, pass each destination's copied chat reference and a distinct
synthetic marker to the send tool. Review the destination and text, approve,
then check each destination for exactly one copy of its marker. For forum
topics, connect a test profile using a TDLib build that supports topics,
and verify that the marker appears in the reviewed topic.

In **Agents**, **Disconnect Telegram** closes the local client so you can
reconnect to the same session. **Sign out of Telegram** ends this session,
clears the TDLib cache and turns off agent access. Scan a new QR to sign in again.
Pending agent requests are cancelled and the TDLib session is closed.
**Connect Telegram** reopens the saved session without signing in again.

In **Telegram settings → Telegram accounts**, add a labeled account and scan its QR code. You can return to a saved account without signing out. Use **Rename selected account** to change its local label. The picker is also available on the connection screen. The conversation header identifies the selected account when you have multiple accounts or have renamed the primary account. BB keeps a separate TDLib database and media cache for each selection. Switching accounts closes the old conversation and applies the chat permissions and optional agent tools for the verified Telegram account you open. The optional tools start disabled for a new account. Agent send approvals identify the selected account when the panel shows its label. Unsent text, formatting, and link-preview choices stay with their chat or forum topic when switching accounts or layouts in the same browser tab. Local drafts are held in memory until you sign out of that account, close the browser tab, or reload the page.

**Chat details** can move a chat from the main list to Archive or restore it.
Telegram checks whether the move is allowed, and the current conversation
remains open while its list updates.

Use **Select messages** in a conversation or forum topic to select up to 100 messages, then choose **Copy selected text**, **Forward selected messages**, or **Review selected deletion**. Copy includes text and captions in chronological order when the selection permits copying. In formatted messages, copy also includes quotes, list markers, LaTeX source, and table cells separated by tabs. Editors that accept HTML can paste the supported structure and inline formatting, while plain-text editors get the tab-separated text. The same action is available in chat and topic search results. Spoilers are masked in both formats. For forwarding, review one destination and confirm the selection. BB checks permissions for every message before forwarding. BB shows only the deletion options that Telegram allows for every selected message and checks permissions again before submitting the batch.
