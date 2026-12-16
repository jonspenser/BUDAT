import SwiftUI
import WidgetKit
import AppIntents

struct MultiBuoyConfigurationIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose Buoys"
    static var description = IntentDescription("Choose the four buoys shown by this widget.")

    @Parameter(title: "Buoy 1", default: .nw)
    var buoy1: BuoySelection

    @Parameter(title: "Buoy 2", default: .waimea)
    var buoy2: BuoySelection

    @Parameter(title: "Buoy 3", default: .barbers)
    var buoy3: BuoySelection

    @Parameter(title: "Buoy 4", default: .hilo)
    var buoy4: BuoySelection

    func perform() async throws -> some IntentResult {
        .result()
    }
}

struct MultiBuoyEntry: TimelineEntry {
    let date: Date
    let buoys: [BuoyEntry]
}

/// Downloads all the chosen buoys at the same time.
private func fetchBuoys(_ selections: [BuoySelection]) async -> [BuoyEntry] {
    let stations = selections.map { resolvedStation($0) }
    let readings: [Int: Reading] = await withTaskGroup(of: (Int, Reading?).self) { group in
        for (index, station) in stations.enumerated() {
            group.addTask { (index, await fetchReading(stationId: station.id)) }
        }
        var found: [Int: Reading] = [:]
        for await (index, reading) in group {
            if let reading = reading { found[index] = reading }
        }
        return found
    }
    return stations.enumerated().map { index, station -> BuoyEntry in
        let reading = readings[index]
        return BuoyEntry(
            date: reading?.date ?? Date(),
            stationName: station.name,
            heightFeet: reading?.height.map { $0 * 3.28084 },
            period: reading?.period,
            direction: reading?.direction
        )
    }
}

struct MultiBuoyProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> MultiBuoyEntry {
        let now = Date()
        return MultiBuoyEntry(date: now, buoys: [
            BuoyEntry(date: now, stationName: "NW BUOY", heightFeet: 8.2, period: 16, direction: 330),
            BuoyEntry(date: now, stationName: "WAIMEA BAY", heightFeet: 4.1, period: 14, direction: 315),
            BuoyEntry(date: now, stationName: "BARBERS PT", heightFeet: 3.0, period: 13, direction: 310),
            BuoyEntry(date: now, stationName: "HILO", heightFeet: 3.4, period: 10, direction: 75),
        ])
    }

    func snapshot(for configuration: MultiBuoyConfigurationIntent, in context: Context) async -> MultiBuoyEntry {
        await entry(for: configuration)
    }

    func timeline(for configuration: MultiBuoyConfigurationIntent, in context: Context) async -> Timeline<MultiBuoyEntry> {
        let entry = await entry(for: configuration)
        let next = Calendar.current.date(byAdding: .minute, value: 15, to: Date()) ?? Date().addingTimeInterval(900)
        return Timeline(entries: [entry], policy: .after(next))
    }

    private func entry(for configuration: MultiBuoyConfigurationIntent) async -> MultiBuoyEntry {
        let buoys = await fetchBuoys([configuration.buoy1, configuration.buoy2, configuration.buoy3, configuration.buoy4])
        return MultiBuoyEntry(date: Date(), buoys: buoys)
    }
}

private func periodText(_ buoy: BuoyEntry) -> String {
    buoy.period.map { "\(Int($0.rounded()))s" } ?? "--"
}

private func degreesText(_ buoy: BuoyEntry) -> String {
    buoy.direction.map { "\(Int($0.rounded()))°" } ?? "--°"
}

/// One buoy in the medium widget's 2 x 2 grid.
struct BuoyTile: View {
    let buoy: BuoyEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(buoy.stationName)
                .font(.system(size: 11, weight: .bold, design: .rounded))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            if let feet = buoy.heightFeet {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(String(format: "%.1f", feet))
                        .font(.system(size: 28, weight: .bold, design: .rounded).monospacedDigit())
                    Text("ft")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(.secondary)
                    Text(periodText(buoy))
                        .font(.system(size: 18, weight: .semibold, design: .rounded).monospacedDigit())
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                HStack(spacing: 3) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 11, weight: .bold))
                        .rotationEffect(.degrees((buoy.direction ?? 180) + 180))
                    Text(degreesText(buoy))
                        .font(.system(size: 13, weight: .medium, design: .rounded).monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            } else {
                Text("OFFLINE")
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(.secondary)
                    .padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One buoy in the large widget's list.
struct BuoyRow: View {
    let buoy: BuoyEntry

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(buoy.stationName)
                    .font(.system(size: 16, weight: .bold, design: .rounded))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                if buoy.heightFeet != nil {
                    Text(buoy.date, style: .time)
                        .font(.system(size: 11, weight: .medium, design: .rounded))
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 4)
            if let feet = buoy.heightFeet {
                Text(String(format: "%.1fft", feet))
                    .font(.system(size: 30, weight: .bold, design: .rounded).monospacedDigit())
                Text(periodText(buoy))
                    .font(.system(size: 22, weight: .semibold, design: .rounded).monospacedDigit())
                HStack(spacing: 2) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 16, weight: .bold))
                        .rotationEffect(.degrees((buoy.direction ?? 180) + 180))
                    Text(degreesText(buoy))
                        .font(.system(size: 20, weight: .semibold, design: .rounded).monospacedDigit())
                }
                .frame(width: 84, alignment: .trailing)
            } else {
                Text("OFFLINE")
                    .font(.system(size: 18, weight: .semibold, design: .rounded))
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
}

struct MultiBuoyView: View {
    @Environment(\.widgetFamily) private var family
    let entry: MultiBuoyEntry

    var body: some View {
        if family == .systemLarge {
            VStack(spacing: 14) {
                ForEach(Array(entry.buoys.enumerated()), id: \.offset) { _, buoy in
                    BuoyRow(buoy: buoy)
                }
            }
            .frame(maxHeight: .infinity, alignment: .center)
            .widgetURL(URL(string: "budat1://"))
        } else {
            LazyVGrid(
                columns: [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)],
                spacing: 12
            ) {
                ForEach(Array(entry.buoys.enumerated()), id: \.offset) { _, buoy in
                    BuoyTile(buoy: buoy)
                }
            }
            .widgetURL(URL(string: "budat1://"))
        }
    }
}

struct MultiBuoyWidget: Widget {
    let kind = "BUDATMultiBuoy"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind, intent: MultiBuoyConfigurationIntent.self, provider: MultiBuoyProvider()) { entry in
            MultiBuoyView(entry: entry)
                .budatWidgetBackground()
        }
        .configurationDisplayName("BUDAT Buoys")
        .description("Height, period, and direction for four buoys at once.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}
