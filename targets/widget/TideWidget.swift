import SwiftUI
import WidgetKit

struct TideEvent {
    let date: Date
    let feet: Double
    let isHigh: Bool
}

struct TideEntry: TimelineEntry {
    let date: Date
    let stationName: String
    let upcoming: [TideEvent] // soonest first
}

private let hawaii = TimeZone(identifier: "Pacific/Honolulu")!

/// "3:12P", in Hawaii time.
private func tideClock(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = hawaii
    formatter.dateFormat = "h:mma"
    return formatter.string(from: date)
        .replacingOccurrences(of: "AM", with: "A")
        .replacingOccurrences(of: "PM", with: "P")
}

/// "TODAY", "TOMORROW", or a weekday like "THU".
private func tideDay(_ date: Date, now: Date) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = hawaii
    let days = calendar.dateComponents(
        [.day],
        from: calendar.startOfDay(for: now),
        to: calendar.startOfDay(for: date)
    ).day ?? 0
    if days <= 0 { return "TODAY" }
    if days == 1 { return "TOMORROW" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = hawaii
    formatter.dateFormat = "EEE"
    return formatter.string(from: date).uppercased()
}

private struct TideResponse: Decodable {
    struct Prediction: Decodable {
        let t: String
        let v: String
        let type: String
    }
    let predictions: [Prediction]?
}

/// High and low tides from yesterday through about three days ahead (NOAA CO-OPS, times in GMT).
private func fetchTideEvents(stationId: String) async -> [TideEvent] {
    var utcCalendar = Calendar(identifier: .gregorian)
    utcCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let begin = utcCalendar.date(byAdding: .day, value: -1, to: Date()) ?? Date()

    let dayFormat = DateFormatter()
    dayFormat.locale = Locale(identifier: "en_US_POSIX")
    dayFormat.timeZone = TimeZone(secondsFromGMT: 0)
    dayFormat.dateFormat = "yyyyMMdd"

    var components = URLComponents(string: "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter")!
    components.queryItems = [
        URLQueryItem(name: "product", value: "predictions"),
        URLQueryItem(name: "application", value: "BUDAT"),
        URLQueryItem(name: "begin_date", value: dayFormat.string(from: begin)),
        URLQueryItem(name: "range", value: "96"),
        URLQueryItem(name: "datum", value: "MLLW"),
        URLQueryItem(name: "station", value: stationId),
        URLQueryItem(name: "time_zone", value: "gmt"),
        URLQueryItem(name: "units", value: "english"),
        URLQueryItem(name: "interval", value: "hilo"),
        URLQueryItem(name: "format", value: "json"),
    ]
    guard let url = components.url,
          let (data, response) = try? await URLSession.shared.data(from: url),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let decoded = try? JSONDecoder().decode(TideResponse.self, from: data) else { return [] }

    let timeFormat = DateFormatter()
    timeFormat.locale = Locale(identifier: "en_US_POSIX")
    timeFormat.timeZone = TimeZone(secondsFromGMT: 0)
    timeFormat.dateFormat = "yyyy-MM-dd HH:mm"

    return (decoded.predictions ?? [])
        .compactMap { prediction -> TideEvent? in
            guard let date = timeFormat.date(from: prediction.t), let feet = Double(prediction.v) else { return nil }
            return TideEvent(date: date, feet: feet, isHigh: prediction.type == "H")
        }
        .sorted { $0.date < $1.date }
}

/// One entry now plus one each time a tide turns, so the widget moves on to the
/// next tide by itself without another download.
private func loadTideEntries(limit: Int = 12) async -> [TideEntry] {
    let defaults = UserDefaults(suiteName: appGroup)
    let stationId = defaults?.string(forKey: "tideStationId") ?? "1615680"
    let stationName = defaults?.string(forKey: "tideStationName") ?? "KAHULUI"
    let events = await fetchTideEvents(stationId: stationId)
    let now = Date()
    let moments = [now] + events.map { $0.date }.filter { $0 > now }
    return moments.prefix(limit).map { moment in
        TideEntry(
            date: moment,
            stationName: stationName,
            upcoming: Array(events.filter { $0.date > moment }.prefix(4))
        )
    }
}

struct TideProvider: TimelineProvider {
    func placeholder(in context: Context) -> TideEntry {
        let now = Date()
        return TideEntry(date: now, stationName: "KAHULUI", upcoming: [
            TideEvent(date: now.addingTimeInterval(3 * 3600), feet: 1.8, isHigh: true),
            TideEvent(date: now.addingTimeInterval(9 * 3600), feet: 0.3, isHigh: false),
        ])
    }

    func getSnapshot(in context: Context, completion: @escaping (TideEntry) -> Void) {
        Task {
            let entries = await loadTideEntries(limit: 1)
            completion(entries.first ?? placeholder(in: context))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TideEntry>) -> Void) {
        Task {
            let entries = await loadTideEntries()
            let refresh = Date().addingTimeInterval(6 * 3600)
            completion(Timeline(entries: entries, policy: .after(refresh)))
        }
    }
}

struct TideWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TideEntry

    private var next: TideEvent? { entry.upcoming.first }
    private func label(_ event: TideEvent) -> String { event.isHigh ? "HIGH" : "LOW" }
    private func feet(_ event: TideEvent) -> String { String(format: "%.1fft", event.feet) }
    private func arrow(_ event: TideEvent) -> String { event.isHigh ? "arrow.up" : "arrow.down" }

    var body: some View {
        if family == .accessoryInline {
            if let event = next {
                Text("\(entry.stationName)  \(label(event)) \(feet(event)) \(tideClock(event.date))")
            } else {
                Text("\(entry.stationName)  tide --")
            }
        } else if family == .accessoryRectangular {
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.stationName)
                    .font(.caption.bold())
                    .lineLimit(1)
                if let event = next {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Image(systemName: arrow(event))
                            .font(.system(size: 15, weight: .bold))
                        Text(label(event))
                            .font(.system(size: 20, weight: .bold, design: .rounded))
                        Text(tideClock(event.date))
                            .font(.system(size: 20, weight: .semibold, design: .rounded).monospacedDigit())
                    }
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    Text(feet(event))
                        .font(.caption.monospacedDigit())
                } else {
                    Text("No tide data")
                        .font(.caption)
                }
            }
            .widgetURL(URL(string: "budat1://"))
        } else if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                if let event = next {
                    VStack(spacing: 0) {
                        Image(systemName: arrow(event))
                            .font(.system(size: 12, weight: .bold))
                        Text(feet(event))
                            .font(.system(size: 13, weight: .heavy, design: .rounded).monospacedDigit())
                        Text(tideClock(event.date))
                            .font(.system(size: 9, weight: .semibold, design: .rounded))
                    }
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                } else {
                    Text("--")
                }
            }
            .widgetURL(URL(string: "budat1://"))
        } else if family == .systemMedium {
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.stationName)
                        .font(.system(size: 16, weight: .bold, design: .rounded))
                        .lineLimit(1)
                    if let event = next {
                        Text(event.isHigh ? "RISING" : "FALLING")
                            .font(.system(size: 12, weight: .semibold, design: .rounded))
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                        Text("NEXT \(label(event))")
                            .font(.system(size: 12, weight: .semibold, design: .rounded))
                            .foregroundStyle(.secondary)
                        Text(tideClock(event.date))
                            .font(.system(size: 34, weight: .bold, design: .rounded).monospacedDigit())
                        Text(feet(event))
                            .font(.system(size: 18, weight: .semibold, design: .rounded).monospacedDigit())
                    } else {
                        Text("No tide data")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(entry.upcoming.enumerated()), id: \.offset) { _, event in
                        HStack(spacing: 6) {
                            Image(systemName: arrow(event))
                                .font(.system(size: 11, weight: .bold))
                                .frame(width: 12)
                            Text(tideDay(event.date, now: entry.date))
                                .font(.system(size: 11, weight: .medium, design: .rounded))
                                .foregroundStyle(.secondary)
                                .frame(width: 62, alignment: .leading)
                            Text(tideClock(event.date))
                                .font(.system(size: 14, weight: .semibold, design: .rounded).monospacedDigit())
                            Spacer(minLength: 0)
                            Text(feet(event))
                                .font(.system(size: 14, weight: .medium, design: .rounded).monospacedDigit())
                        }
                        .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .widgetURL(URL(string: "budat1://"))
        } else {
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.stationName)
                    .font(.system(size: 15, weight: .bold, design: .rounded))
                    .lineLimit(1)
                if let event = next {
                    Text(event.isHigh ? "RISING" : "FALLING")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    HStack(spacing: 3) {
                        Image(systemName: arrow(event))
                            .font(.system(size: 13, weight: .bold))
                        Text(label(event))
                            .font(.system(size: 14, weight: .bold, design: .rounded))
                    }
                    Text(tideClock(event.date))
                        .font(.system(size: 32, weight: .bold, design: .rounded).monospacedDigit())
                        .minimumScaleFactor(0.7)
                    Text(feet(event))
                        .font(.system(size: 16, weight: .semibold, design: .rounded).monospacedDigit())
                } else {
                    Text("No tide data")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .widgetURL(URL(string: "budat1://"))
        }
    }
}

struct TideWidget: Widget {
    let kind = "BUDATTide"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TideProvider()) { entry in
            TideWidgetView(entry: entry)
                .budatWidgetBackground()
        }
        .configurationDisplayName("BUDAT Tide")
        .description("Next high and low tide for the tide station you picked in BUDAT.")
        .supportedFamilies([.accessoryInline, .accessoryRectangular, .accessoryCircular, .systemSmall, .systemMedium])
    }
}
