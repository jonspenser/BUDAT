import SwiftUI
import WidgetKit
import AppIntents

let appGroup = "group.com.budat.app"

struct BuoyEntry: TimelineEntry {
    let date: Date
    let stationName: String
    let heightFeet: Double?
    let period: Double?
    let direction: Double?
}

enum BuoySelection: String, AppEnum {
    case nw, ne, hanalei, waimea, pauwela, barbers, hilo, lanai, sw, se

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Buoy")
    static var caseDisplayRepresentations: [BuoySelection: DisplayRepresentation] = [
        .nw: "NW Buoy", .ne: "NE Buoy",
        .hanalei: "Hanalei", .waimea: "Waimea Bay", .pauwela: "Pauwela",
        .barbers: "Barbers Pt", .hilo: "Hilo", .lanai: "Lanai",
        .sw: "SW Buoy", .se: "SE Buoy",
    ]

    var station: (id: String, name: String) {
        switch self {
        case .nw: return ("51001", "NW BUOY")
        case .ne: return ("51000", "NE BUOY")
        case .hanalei: return ("51208", "HANALEI")
        case .waimea: return ("51201", "WAIMEA BAY")
        case .pauwela: return ("51205", "PAUWELA")
        case .barbers: return ("51212", "BARBERS PT")
        case .hilo: return ("51206", "HILO")
        case .lanai: return ("51213", "LANAI")
        case .sw: return ("51002", "SW BUOY")
        case .se: return ("51004", "SE BUOY")
        }
    }
}

struct BuoyWidgetConfigurationIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose Buoy"
    static var description = IntentDescription("Choose the buoy shown by this widget.")

    @Parameter(title: "Buoy", default: .waimea)
    var buoy: BuoySelection

    func perform() async throws -> some IntentResult {
        .result()
    }
}

struct Provider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> BuoyEntry {
        BuoyEntry(date: .now, stationName: "PAUWELA", heightFeet: 6.2, period: 15, direction: 315)
    }

    func snapshot(for configuration: BuoyWidgetConfigurationIntent, in context: Context) async -> BuoyEntry {
        await entry(for: configuration)
    }

    func timeline(for configuration: BuoyWidgetConfigurationIntent, in context: Context) async -> Timeline<BuoyEntry> {
        let entry = await entry(for: configuration)
        let next = Calendar.current.date(byAdding: .minute, value: 15, to: .now)!
        return Timeline(entries: [entry], policy: .after(next))
    }

    private func entry(for configuration: BuoyWidgetConfigurationIntent) async -> BuoyEntry {
        let station = configuration.buoy.station
        let reading = await fetchReading(stationId: station.0)
        return BuoyEntry(
            date: reading?.date ?? .now,
            stationName: station.1,
            heightFeet: reading?.height.map { $0 * 3.28084 },
            period: reading?.period,
            direction: reading?.direction
        )
    }
}

struct Reading {
    let date: Date?
    let height: Double?
    let period: Double?
    let direction: Double?
}

private let compass: [String: Double] = [
    "N": 0, "NNE": 22.5, "NE": 45, "ENE": 67.5, "E": 90, "ESE": 112.5,
    "SE": 135, "SSE": 157.5, "S": 180, "SSW": 202.5, "SW": 225,
    "WSW": 247.5, "W": 270, "WNW": 292.5, "NW": 315, "NNW": 337.5,
]

/// Newest swell reading for a buoy: the swell summary (.spec) when it has one,
/// otherwise the plain wave reading (.txt) that nearshore buoys publish.
func fetchReading(stationId: String) async -> Reading? {
    if let reading = await fetchSpecReading(stationId: stationId) { return reading }
    return await fetchStdmetReading(stationId: stationId)
}

private func fetchText(_ urlString: String) async -> String? {
    guard let url = URL(string: urlString),
          let (data, response) = try? await URLSession.shared.data(from: url),
          (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
    return String(data: data, encoding: .utf8)
}

private func observationDate(_ row: [String: String]) -> Date? {
    let parts = ["YY", "MM", "DD", "hh", "mm"].compactMap { row[$0].flatMap(Int.init) }
    guard parts.count == 5 else { return nil }
    var utcCalendar = Calendar(identifier: .gregorian)
    utcCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
    return utcCalendar.date(from: DateComponents(
        year: parts[0] < 100 ? 2000 + parts[0] : parts[0],
        month: parts[1],
        day: parts[2],
        hour: parts[3],
        minute: parts[4]
    ))
}

/// The newest rows of an NDBC realtime file, each keyed by its column header.
private func newestRows(_ text: String, limit: Int = 12) -> [[String: String]] {
    let lines = text.split(whereSeparator: \.isNewline).map(String.init)
    guard lines.count > 2 else { return [] }
    let headers = lines[0].replacingOccurrences(of: "#", with: "").split(whereSeparator: \.isWhitespace).map(String.init)
    return lines[2..<min(lines.count, 2 + limit)].compactMap { line -> [String: String]? in
        let values = line.split(whereSeparator: \.isWhitespace).map(String.init)
        guard values.count >= headers.count else { return nil }
        return Dictionary(zip(headers, values), uniquingKeysWith: { first, _ in first })
    }
}

private func fetchSpecReading(stationId: String) async -> Reading? {
    guard let text = await fetchText("https://www.ndbc.noaa.gov/data/realtime2/\(stationId).spec") else { return nil }
    for row in newestRows(text) {
        func number(_ key: String) -> Double? {
            guard let raw = row[key], raw != "MM", let value = Double(raw), value < 90 else { return nil }
            return value
        }
        // Skip rows where the buoy didn't report a swell
        guard let height = number("SwH"), let period = number("SwP") else { continue }
        let date = observationDate(row)
        // .spec only has a 16-point compass word; .swdir has whole degrees per wave period
        var direction = row["SwD"].flatMap { compass[$0] }
        // MWD is NOAA's direction at the dominant period, in whole degrees. When the
        // swell is the dominant wave, use it; otherwise MWD describes the wind waves,
        // so take the swell's direction from .swdir.
        let mwd = row["MWD"].flatMap { Double($0) }.flatMap { $0 < 361 ? $0 : nil }
        if period > 0, let mwd, let dpd = await dominantPeriod(stationId: stationId, date: date),
           abs(1 / dpd - 1 / period) <= 0.006 {
            direction = mwd
        } else if period > 0, let exact = await exactDirection(stationId: stationId, date: date, period: period) {
            direction = exact
        }
        return Reading(date: date, height: height, period: period, direction: direction)
    }
    return nil
}

private func fetchStdmetReading(stationId: String) async -> Reading? {
    guard let text = await fetchText("https://www.ndbc.noaa.gov/data/realtime2/\(stationId).txt") else { return nil }
    for row in newestRows(text) {
        func number(_ key: String, below limit: Double) -> Double? {
            guard let raw = row[key], raw != "MM", let value = Double(raw), value < limit else { return nil }
            return value
        }
        guard let height = number("WVHT", below: 90) else { continue }
        return Reading(
            date: observationDate(row),
            height: height,
            period: number("DPD", below: 90),
            direction: number("MWD", below: 361)
        )
    }
    return nil
}

/// Dominant wave period (DPD) of the .txt reading taken at `date`.
private func dominantPeriod(stationId: String, date: Date?) async -> Double? {
    guard let date,
          let text = await fetchText("https://www.ndbc.noaa.gov/data/realtime2/\(stationId).txt") else { return nil }
    for row in newestRows(text, limit: 24) where observationDate(row) == date {
        guard let raw = row["DPD"], let value = Double(raw), value > 0, value < 90 else { return nil }
        return value
    }
    return nil
}

/// Direction (degT, waves coming from) at the swell's peak period, from the buoy's .swdir file.
private func exactDirection(stationId: String, date: Date?, period: Double) async -> Double? {
    guard let url = URL(string: "https://www.ndbc.noaa.gov/data/realtime2/\(stationId).swdir") else { return nil }
    var request = URLRequest(url: url)
    request.setValue("bytes=0-8191", forHTTPHeaderField: "Range")
    guard let (data, response) = try? await URLSession.shared.data(for: request),
          let status = (response as? HTTPURLResponse)?.statusCode, status == 200 || status == 206,
          let text = String(data: data, encoding: .utf8) else { return nil }
    var lines = text.split(whereSeparator: \.isNewline).map(String.init).filter { !$0.hasPrefix("#") }
    // The byte range cuts the last line short
    if status == 206, !text.hasSuffix("\n") { lines = Array(lines.dropLast()) }

    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    var best: (diff: TimeInterval, bins: [(freq: Double, dir: Double)])?
    for line in lines {
        let c = line.split(whereSeparator: \.isWhitespace).map(String.init)
        guard c.count >= 7, let y = Int(c[0]), let mo = Int(c[1]), let d = Int(c[2]),
              let h = Int(c[3]), let mi = Int(c[4]),
              let rowDate = calendar.date(from: DateComponents(
                  year: y < 100 ? 2000 + y : y, month: mo, day: d, hour: h, minute: mi)) else { continue }
        let diff = date.map { abs(rowDate.timeIntervalSince($0)) } ?? 0
        if let b = best, b.diff <= diff { continue }
        var bins: [(freq: Double, dir: Double)] = []
        var i = 5
        while i + 1 < c.count {
            if let dir = Double(c[i]),
               let freq = Double(c[i + 1].trimmingCharacters(in: CharacterSet(charactersIn: "()"))) {
                bins.append((freq, dir))
            }
            i += 2
        }
        best = (diff, bins)
    }
    guard let found = best, found.diff <= 35 * 60, !found.bins.isEmpty else { return nil }
    let target = 1 / period
    guard let bin = found.bins.min(by: { abs($0.freq - target) < abs($1.freq - target) }),
          bin.dir >= 0, bin.dir < 360 else { return nil }
    return bin.dir.rounded()
}

struct BuoyWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: BuoyEntry

    private var height: String { entry.heightFeet.map { String(format: "%.1fft", $0) } ?? "--" }
    private var compactHeight: String { entry.heightFeet.map { String(format: "%.1f′", $0) } ?? "--" }
    private var period: String { entry.period.map { "\(Int($0.rounded()))s" } ?? "--" }
    private var degrees: String { entry.direction.map { "\(Int($0.rounded()))°" } ?? "--°" }

    var body: some View {
        if family == .accessoryInline {
            Text("\(entry.stationName)  \(height) @ \(period)  \(degrees)")
        } else if family == .accessoryRectangular {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(entry.stationName)
                        .font(.caption.bold())
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(entry.date, style: .time)
                        .font(.caption2.monospacedDigit())
                        .lineLimit(1)
                }
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(compactHeight)
                        .font(.system(size: 27, weight: .bold, design: .rounded).monospacedDigit())
                    Text(period)
                        .font(.system(size: 18, weight: .semibold, design: .rounded).monospacedDigit())
                    Spacer(minLength: 1)
                    Image(systemName: "arrow.up")
                        .font(.system(size: 15, weight: .bold))
                        .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                    Text(degrees)
                        .font(.system(size: 18, weight: .semibold, design: .rounded).monospacedDigit())
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            }
            .widgetURL(URL(string: "budat1://"))
        } else if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                ViewThatFits(in: .vertical) {
                    VStack(spacing: 0) {
                        HStack(spacing: 2) {
                            Text(String(entry.stationName.prefix(1)))
                                .font(.system(size: 12, weight: .heavy, design: .rounded))
                            Image(systemName: "arrow.up")
                                .font(.system(size: 9, weight: .bold))
                                .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                        }
                        Text(compactHeight)
                            .font(.system(size: 14, weight: .heavy, design: .rounded).monospacedDigit())
                        Text(period)
                            .font(.system(size: 8, weight: .semibold, design: .rounded).monospacedDigit())
                    }
                    VStack(spacing: 1) {
                        HStack(spacing: 2) {
                            Text(String(entry.stationName.prefix(1)))
                                .font(.system(size: 13, weight: .heavy, design: .rounded))
                            Image(systemName: "arrow.up")
                                .font(.system(size: 10, weight: .bold))
                                .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                        }
                        Text(compactHeight)
                            .font(.system(size: 16, weight: .heavy, design: .rounded).monospacedDigit())
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(2)
            }
            .widgetURL(URL(string: "budat1://"))
        } else {
            HStack(spacing: 5) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.stationName)
                        .font(.system(size: 18, weight: .bold, design: .rounded))
                        .lineLimit(1)
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(height)
                            .font(.system(size: 50, weight: .bold, design: .rounded).monospacedDigit())
                        Text(period)
                            .font(.system(size: 34, weight: .semibold, design: .rounded).monospacedDigit())
                    }
                    .lineLimit(1)
                }
                HStack(alignment: .center, spacing: 2) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 32, weight: .bold))
                        .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                    Text(degrees)
                        .font(.system(size: 34, weight: .semibold, design: .rounded).monospacedDigit())
                }
                .fixedSize()
            }
            .widgetURL(URL(string: "budat1://"))
        }
    }
}

extension View {
    @ViewBuilder
    func budatWidgetBackground() -> some View {
        if #available(iOS 17.0, *) {
            self.containerBackground(.fill.tertiary, for: .widget)
        } else {
            self
        }
    }
}

struct widget: Widget {
    let kind = "BUDATBuoy"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind, intent: BuoyWidgetConfigurationIntent.self, provider: Provider()) { entry in
            BuoyWidgetView(entry: entry)
                .budatWidgetBackground()
        }
        .configurationDisplayName("BUDAT Buoy")
        .description("Current NOAA height, period, and direction for the buoy you choose.")
        .supportedFamilies([.accessoryInline, .accessoryRectangular, .accessoryCircular, .systemSmall])
    }
}
