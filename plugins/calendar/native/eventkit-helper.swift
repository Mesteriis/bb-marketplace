import EventKit
import Foundation

// JSON-lines helper. Only the explicit "requestAccess" operation can invoke TCC.
let store = EKEventStore()
func parseDate(_ text: String, allDay: Bool = false) -> Date? {
    let formatter = ISO8601DateFormatter()
    if allDay { formatter.formatOptions = [.withFullDate]; formatter.timeZone = .current; return formatter.date(from: text) }
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: text) { return date }
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.date(from: text)
}
func requestedDate(_ input: [String: Any], key: String, default fallback: Date) throws -> Date {
    guard let value = input[key] else { return fallback }
    guard let text = value as? String, let date = parseDate(text) else { throw NSError(domain: "EventKitHelper", code: 400) }
    return date
}
func dateWindows(from: Date, to: Date) throws -> [(Date, Date)] {
    guard from < to else { throw NSError(domain: "EventKitHelper", code: 400) }
    var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    var windows: [(Date, Date)] = []; var start = from
    while start < to {
        guard let next = calendar.date(byAdding: .year, value: 3, to: start), next > start else { throw NSError(domain: "EventKitHelper", code: 400) }
        let end = min(next, to); windows.append((start, end)); start = end
    }
    return windows
}
func validateGuests(_ input: [String: Any], updating: Bool) throws {
    guard let attendees = input["attendees"] else { return }
    guard !updating, let values = attendees as? [Any], values.isEmpty else { throw NSError(domain: "EventKitHelper", code: 502) }
}
let markerPrefix = "\n[bb-meeting-id:"
func splitMarker(_ notes: String?) -> (String?, String?) {
    guard let notes, notes.hasSuffix("]"), let range = notes.range(of: markerPrefix, options: .backwards) else { return (notes, nil) }
    let encoded = String(notes[range.upperBound..<notes.index(before: notes.endIndex)])
    guard let data = Data(base64Encoded: encoded), let id = String(data: data, encoding: .utf8), !id.isEmpty else { return (notes, nil) }
    let description = String(notes[..<range.lowerBound])
    return (description.isEmpty ? nil : description, id)
}
func notesWithMarker(_ description: String?, _ meetingId: String?) -> String? {
    guard let meetingId, !meetingId.isEmpty else { return description }
    return (description ?? "") + markerPrefix + Data(meetingId.utf8).base64EncodedString() + "]"
}
func reply(_ id: String?, _ result: Any?, _ error: String? = nil) {
    var value: [String: Any] = ["ok": error == nil]
    if let id { value["id"] = id }
    if let result { value["result"] = result }
    if let error { value["error"] = error }
    if let data = try? JSONSerialization.data(withJSONObject: value), let line = String(data: data, encoding: .utf8) { print(line); fflush(stdout) }
}
func calendarJSON(_ calendar: EKCalendar) -> [String: Any] {
    ["source": "eventkit", "accountId": "mac", "calendarId": calendar.calendarIdentifier, "name": calendar.title,
     "canRead": true, "canWrite": calendar.allowsContentModifications]
}
func eventJSON(_ event: EKEvent) -> [String: Any] {
    let allDay = event.isAllDay
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = allDay ? [.withFullDate] : [.withInternetDateTime]
    if allDay { formatter.timeZone = .current }
    var result: [String: Any] = ["provider": "eventkit", "accountId": "mac", "calendarId": event.calendar.calendarIdentifier,
            "id": event.eventIdentifier ?? "", "start": formatter.string(from: event.startDate),
            "end": formatter.string(from: event.endDate), "allDay": allDay, "title": event.title ?? ""]
    // External identifier is only a candidate; calendar links must be confirmed separately.
    if let external = event.calendarItemExternalIdentifier, !external.isEmpty { result["iCalUID"] = external }
    if (event.hasRecurrenceRules || event.isDetached), let original = event.occurrenceDate { result["originalStart"] = formatter.string(from: original) }
    if let zone = event.timeZone?.identifier { result["timeZone"] = zone }
    let (description, meetingId) = splitMarker(event.notes)
    if let description { result["description"] = description }
    if let meetingId, !meetingId.hasPrefix("draft:") { result["meetingId"] = meetingId }
    if let location = event.location { result["location"] = location }
    if let url = event.url?.absoluteString { result["conferenceUrl"] = url }
    if let modified = event.lastModifiedDate { result["version"] = String(modified.timeIntervalSince1970) }
    return result
}
func event(_ id: String, _ input: [String: Any]) throws -> EKEvent {
    guard let calendarId = input["calendarId"] as? String,
          let calendar = store.calendars(for: .event).first(where: { $0.calendarIdentifier == calendarId }) else { throw NSError(domain: "EventKitHelper", code: 404) }
    try validateGuests(input, updating: false)
    let item = EKEvent(eventStore: store); item.calendar = calendar
    item.title = input["title"] as? String ?? ""
    let marker = (input["meetingId"] as? String) ?? (input["idempotencyKey"] as? String).map { "draft:" + $0 }
    item.notes = notesWithMarker(input["description"] as? String, marker)
    item.location = input["location"] as? String
    let allDay = input["allDay"] as? Bool ?? false
    guard let start = (input["start"] as? String).flatMap({ parseDate($0, allDay: allDay) }), let end = (input["end"] as? String).flatMap({ parseDate($0, allDay: allDay) }), end > start else { throw NSError(domain: "EventKitHelper", code: 400) }
    item.isAllDay = allDay; item.startDate = start; item.endDate = end
    if let url = input["conferenceUrl"] as? String { item.url = URL(string: url) }
    return item
}
func matchesOccurrence(eventId: String?, targetId: String, hasRule: Bool, detached: Bool, allDay: Bool, targetAllDay: Bool, occurrence: Date?, targetDate: Date, original: String) -> Bool {
    guard eventId == targetId, (hasRule || detached), allDay == targetAllDay, let occurrence else { return false }
    if allDay { let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withFullDate]; formatter.timeZone = .current; return formatter.string(from: occurrence) == original }
    return abs(occurrence.timeIntervalSince(targetDate)) < 0.001
}
func selectedEvent(_ input: [String: Any], original: String?) throws -> EKEvent {
    guard let eventId = input["eventId"] as? String, let calendarId = input["calendarId"] as? String,
          let calendar = store.calendars(for: .event).first(where: { $0.calendarIdentifier == calendarId }) else { throw NSError(domain: "EventKitHelper", code: 404) }
    guard let original else {
        guard let item = store.event(withIdentifier: eventId), item.calendar.calendarIdentifier == calendarId,
              !item.hasRecurrenceRules && !item.isDetached else { throw NSError(domain: "EventKitHelper", code: 409) }
        return item
    }
    let allDay = original.count == 10
    guard let date = parseDate(original, allDay: allDay) else { throw NSError(domain: "EventKitHelper", code: 400) }
    let cal = Calendar(identifier: .gregorian)
    guard let from = cal.date(byAdding: .year, value: -4, to: date), let to = cal.date(byAdding: .year, value: 4, to: date) else { throw NSError(domain: "EventKitHelper", code: 400) }
    var matches: [String: EKEvent] = [:]
    for (start, end) in try dateWindows(from: from, to: to) {
        for item in store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: [calendar])) {
            if matchesOccurrence(eventId: item.eventIdentifier, targetId: eventId, hasRule: item.hasRecurrenceRules, detached: item.isDetached, allDay: item.isAllDay, targetAllDay: allDay, occurrence: item.occurrenceDate, targetDate: date, original: original) { matches[(item.eventIdentifier ?? "") + "#" + String(item.startDate.timeIntervalSince1970)] = item }
        }
    }
    guard matches.count == 1, let match = matches.values.first else { throw NSError(domain: "EventKitHelper", code: 409) }
    return match
}
if CommandLine.arguments.contains("--synthetic-serialization") || CommandLine.arguments.contains("--synthetic-all-day") || CommandLine.arguments.contains("--synthetic-draft") {
    let sample = EKEvent(eventStore: store)
    sample.calendar = EKCalendar(for: .event, eventStore: store)
    sample.title = "Synthetic"
    sample.notes = notesWithMarker("Synthetic description", CommandLine.arguments.contains("--synthetic-draft") ? "draft:test-key" : "mtg_synthetic")
    sample.isAllDay = CommandLine.arguments.contains("--synthetic-all-day")
    if sample.isAllDay { sample.addRecurrenceRule(EKRecurrenceRule(recurrenceWith: .daily, interval: 1, end: nil)) }
    sample.startDate = sample.isAllDay ? parseDate("1970-01-01", allDay: true)! : Date(timeIntervalSince1970: 0)
    sample.endDate = sample.isAllDay ? parseDate("1970-01-02", allDay: true)! : Date(timeIntervalSince1970: 3600)
    reply("synthetic", eventJSON(sample))
    exit(0)
}
if CommandLine.arguments.contains("--synthetic-dates") {
    let start = parseDate("2020-01-01T00:00:00Z")!; let end = parseDate("2028-01-01T00:00:00Z")!
    let windows = try! dateWindows(from: start, to: end)
    let invalidRejected = (try? requestedDate(["from":"wrong"], key:"from", default:start)) == nil
    let reversedRejected = (try? dateWindows(from:end, to:start)) == nil
    let guestsRejected = (try? validateGuests(["attendees": []], updating:true)) == nil
    reply("synthetic", ["fractional": parseDate("1970-01-01T00:00:00.123Z")!.timeIntervalSince1970, "offset": parseDate("1970-01-01T01:00:00.123+01:00")!.timeIntervalSince1970, "plain": parseDate("1970-01-01T00:00:00Z")!.timeIntervalSince1970, "invalidRejected": invalidRejected, "reversedRejected": reversedRejected, "windows": windows.map { [ISO8601DateFormatter().string(from: $0.0), ISO8601DateFormatter().string(from: $0.1)] }, "guestsRejected": guestsRejected])
    exit(0)
}
if CommandLine.arguments.contains("--synthetic-occurrence") {
    let target = parseDate("2026-01-10T09:00:00Z")!
    let moved = matchesOccurrence(eventId:"id", targetId:"id", hasRule:false, detached:true, allDay:false, targetAllDay:false, occurrence:target, targetDate:target, original:"2026-01-10T09:00:00Z")
    let wrong = matchesOccurrence(eventId:"id", targetId:"id", hasRule:true, detached:false, allDay:false, targetAllDay:false, occurrence:target.addingTimeInterval(86400), targetDate:target, original:"2026-01-10T09:00:00Z")
    let single = matchesOccurrence(eventId:"id", targetId:"id", hasRule:false, detached:false, allDay:false, targetAllDay:false, occurrence:target, targetDate:target, original:"2026-01-10T09:00:00Z")
    reply("synthetic", ["moved":moved, "wrong":wrong, "single":single]); exit(0)
}
while let line = readLine() {
    guard let data = line.data(using: .utf8), let input = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = input["id"] as? String, let op = input["op"] as? String else { reply(nil, nil, "invalid request"); continue }
    do {
        switch op {
        case "status":
            reply(id, ["authorization": EKEventStore.authorizationStatus(for: .event).rawValue])
        case "requestAccess":
            if #available(macOS 14.0, *) { store.requestFullAccessToEvents { granted, error in reply(id, ["granted": granted], error?.localizedDescription) } }
            else { store.requestAccess(to: .event) { granted, error in reply(id, ["granted": granted], error?.localizedDescription) } }
        case "listCalendars": reply(id, store.calendars(for: .event).map(calendarJSON))
        case "listEvents":
            guard let calendarId = input["calendarId"] as? String, let calendar = store.calendars(for: .event).first(where: { $0.calendarIdentifier == calendarId }) else { throw NSError(domain: "EventKitHelper", code: 404) }
            let now = Date(); let gregorian = Calendar(identifier: .gregorian)
            let from = try requestedDate(input, key: "from", default: gregorian.date(byAdding: .year, value: -4, to: now)!)
            let to = try requestedDate(input, key: "to", default: gregorian.date(byAdding: .year, value: 4, to: now)!)
            var events: [String: EKEvent] = [:]
            for (start, end) in try dateWindows(from: from, to: to) {
                for item in store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: [calendar])) {
                    let key = (item.eventIdentifier ?? "") + "#" + String(item.occurrenceDate?.timeIntervalSince1970 ?? item.startDate.timeIntervalSince1970)
                    events[key] = item
                }
            }
            reply(id, events.values.map(eventJSON))
        case "findMeetingEvent":
            guard let calendarId = input["calendarId"] as? String, let meetingId = input["meetingId"] as? String,
                  let calendar = store.calendars(for: .event).first(where: { $0.calendarIdentifier == calendarId }) else { throw NSError(domain: "EventKitHelper", code: 404) }
            let now = Date(); let gregorian = Calendar(identifier: .gregorian)
            guard let from = gregorian.date(byAdding: .year, value: -4, to: now), let to = gregorian.date(byAdding: .year, value: 4, to: now) else { throw NSError(domain: "EventKitHelper", code: 400) }
            var unique: [String: EKEvent] = [:]
            for (start, end) in try dateWindows(from: from, to: to) {
                for item in store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: [calendar])) where splitMarker(item.notes).1 == meetingId {
                    let key = (item.eventIdentifier ?? "") + "#" + String(item.occurrenceDate?.timeIntervalSince1970 ?? item.startDate.timeIntervalSince1970)
                    unique[key] = item
                }
            }
            let matches = Array(unique.values)
            guard matches.count <= 1 else { throw NSError(domain: "EventKitHelper", code: 409) }
            reply(id, matches.first.map(eventJSON) ?? NSNull())
        case "createEvent":
            let item = try event(id, input); try store.save(item, span: .thisEvent, commit: true); reply(id, eventJSON(item))
        case "updateEvent":
            let current = try selectedEvent(input, original: input["originalStart"] as? String)
            if let version = input["expectedVersion"] as? String, version != String(current.lastModifiedDate?.timeIntervalSince1970 ?? 0) { throw NSError(domain: "EventKitHelper", code: 409) }
            guard current.calendar.calendarIdentifier == input["calendarId"] as? String else { throw NSError(domain: "EventKitHelper", code: 404) }
            let mutation = input["mutation"] as? [String: Any]
            if mutation?["scope"] as? String == "series" { throw NSError(domain: "EventKitHelper", code: 501) }
            if let original = input["originalStart"] as? String {
                guard let actual = current.occurrenceDate else { throw NSError(domain: "EventKitHelper", code: 409) }
                if current.isAllDay {
                    let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withFullDate]; formatter.timeZone = .current
                    guard original == formatter.string(from: actual) else { throw NSError(domain: "EventKitHelper", code: 409) }
                } else {
                    guard let expected = parseDate(original), abs(expected.timeIntervalSince(actual)) <= 1 else { throw NSError(domain: "EventKitHelper", code: 409) }
                }
            }
            try validateGuests(input, updating: true)
            if let title = input["title"] as? String { current.title = title }
            if input.keys.contains("description") { current.notes = notesWithMarker(input["description"] as? String, splitMarker(current.notes).1) }
            if input.keys.contains("location") { current.location = input["location"] as? String }
            if input.keys.contains("conferenceUrl") { current.url = (input["conferenceUrl"] as? String).flatMap(URL.init(string:)) }
            if let allDay = input["allDay"] as? Bool { current.isAllDay = allDay }
            if let zone = input["timeZone"] as? String { guard let tz = TimeZone(identifier: zone) else { throw NSError(domain: "EventKitHelper", code: 400) }; current.timeZone = tz }
            if let start = input["start"] as? String { guard let date = parseDate(start, allDay: current.isAllDay) else { throw NSError(domain: "EventKitHelper", code: 400) }; current.startDate = date }
            if let end = input["end"] as? String { guard let date = parseDate(end, allDay: current.isAllDay) else { throw NSError(domain: "EventKitHelper", code: 400) }; current.endDate = date }
            guard current.endDate > current.startDate else { throw NSError(domain: "EventKitHelper", code: 400) }
            try store.save(current, span: .thisEvent, commit: true); reply(id, eventJSON(current))
        case "deleteEvent":
            let current = try selectedEvent(input, original: (input["mutation"] as? [String: Any])?["originalStart"] as? String)
            if let version = input["expectedVersion"] as? String, version != String(current.lastModifiedDate?.timeIntervalSince1970 ?? 0) { throw NSError(domain: "EventKitHelper", code: 409) }
            guard current.calendar.calendarIdentifier == input["calendarId"] as? String else { throw NSError(domain: "EventKitHelper", code: 404) }
            let mutation = input["mutation"] as? [String: Any]
            if mutation?["scope"] as? String == "series" { throw NSError(domain: "EventKitHelper", code: 501) }
            if let original = mutation?["originalStart"] as? String {
                guard let actual = current.occurrenceDate else { throw NSError(domain: "EventKitHelper", code: 409) }
                if current.isAllDay {
                    let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withFullDate]; formatter.timeZone = .current
                    guard original == formatter.string(from: actual) else { throw NSError(domain: "EventKitHelper", code: 409) }
                } else {
                    guard let expected = parseDate(original), abs(expected.timeIntervalSince(actual)) <= 1 else { throw NSError(domain: "EventKitHelper", code: 409) }
                }
            }
            try store.remove(current, span: .thisEvent, commit: true); reply(id, ["deleted": true])
        default: reply(id, nil, "unsupported operation")
        }
    } catch {
        let code = (error as NSError).code
        if code == 501 { reply(id, nil, "Изменение всей серии в macOS недоступно; откройте подтверждённое зеркало Google или измените отдельный экземпляр.") }
        else if code == 502 { reply(id, nil, "Изменение гостей в календаре macOS не поддерживается.") }
        else { reply(id, nil, "EventKit operation failed (\(code))") }
    }
}
