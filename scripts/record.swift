#!/usr/bin/env swift
import Foundation
import AVFoundation
import ScreenCaptureKit
import CoreAudio

@available(macOS 12.3, *)
func getDefaultOutputDeviceInfo() -> (name: String, transportType: UInt32, isBuiltIn: Bool)? {
    var deviceID = AudioDeviceID(0)
    var deviceSize = UInt32(MemoryLayout<AudioDeviceID>.size)
    var deviceAddress = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )

    let deviceStatus = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject),
        &deviceAddress,
        0,
        nil,
        &deviceSize,
        &deviceID
    )
    if deviceStatus != noErr {
        return nil
    }

    var name: CFString = "" as CFString
    var nameSize = UInt32(MemoryLayout<CFString>.size)
    var nameAddress = AudioObjectPropertyAddress(
        mSelector: kAudioObjectPropertyName,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    _ = AudioObjectGetPropertyData(
        deviceID,
        &nameAddress,
        0,
        nil,
        &nameSize,
        &name
    )

    var transportType: UInt32 = 0
    var transportSize = UInt32(MemoryLayout<UInt32>.size)
    var transportAddress = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyTransportType,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    _ = AudioObjectGetPropertyData(
        deviceID,
        &transportAddress,
        0,
        nil,
        &transportSize,
        &transportType
    )

    let isBuiltIn = transportType == kAudioDeviceTransportTypeBuiltIn
    return (name as String, transportType, isBuiltIn)
}

@available(macOS 12.3, *)
final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
    private let outputURL: URL
    private let withAudio: Bool
    private let audioOnly: Bool
    private let includeMic: Bool
    private let micOutputURL: URL?
    private var stream: SCStream!
    private let writer: AVAssetWriter
    private let configWidth: Int
    private let configHeight: Int
    private var videoInput: AVAssetWriterInput?
    private var audioInput: AVAssetWriterInput?
    private let sessionQueue = DispatchQueue(label: "meeting.assistant.capture")
    private var started = false
    private var writerStarted = false
    private var videoSamples = 0
    private var audioSamples = 0
    private var pendingVideo: CMSampleBuffer?
    private var pendingAudio: CMSampleBuffer?
    private var micRecorder: AVAudioRecorder?

    init(outputURL: URL, display: SCDisplay, withAudio: Bool, audioOnly: Bool, includeMic: Bool, micOutputURL: URL?) throws {
        self.outputURL = outputURL
        self.withAudio = withAudio
        self.audioOnly = audioOnly
        self.includeMic = includeMic
        self.micOutputURL = micOutputURL

        let config = SCStreamConfiguration()
        let width = (display.width / 2) * 2
        let height = (display.height / 2) * 2
        self.configWidth = width
        self.configHeight = height
        config.width = width
        config.height = height
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.queueDepth = 8
        config.capturesAudio = withAudio
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.sampleRate = 48_000
        config.channelCount = 2

        let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])

        if FileManager.default.fileExists(atPath: outputURL.path) {
            try? FileManager.default.removeItem(at: outputURL)
        }
        let fileType: AVFileType = audioOnly ? .m4a : .mov
        self.writer = try AVAssetWriter(outputURL: outputURL, fileType: fileType)

        super.init()
        self.stream = SCStream(filter: filter, configuration: config, delegate: self)
        if !audioOnly {
            try self.stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: sessionQueue)
        }
        if withAudio {
            try self.stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: sessionQueue)
        }
        if includeMic {
            try self.stream.addStreamOutput(self, type: .microphone, sampleHandlerQueue: sessionQueue)
        }
    }

    func start() async throws {
        if includeMic, let micOutputURL {
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
            ]
            let recorder = try AVAudioRecorder(url: micOutputURL, settings: settings)
            recorder.prepareToRecord()
            recorder.record()
            micRecorder = recorder
        }
        try await stream.startCapture()
    }

    func stop(completion: @escaping () -> Void) {
        stream.stopCapture { _ in
            self.sessionQueue.async {
                if !self.started {
                    fputs("Warning: no capture samples received.\n", stderr)
                    completion()
                    return
                }

                if !self.writerStarted {
                    self.startWriterIfReady()
                }

                if !self.writerStarted {
                    fputs("Warning: writer never started (missing formats).\n", stderr)
                    self.micRecorder?.stop()
                    completion()
                    return
                }

                self.videoInput?.markAsFinished()
                self.audioInput?.markAsFinished()
                if self.videoSamples == 0 && self.audioSamples == 0 {
                    fputs("Warning: zero video/audio samples captured.\n", stderr)
                } else {
                    print("Captured video samples: \(self.videoSamples), audio samples: \(self.audioSamples)")
                }

                self.writer.finishWriting {
                    if self.writer.status != .completed, let error = self.writer.error {
                        fputs("Writer failed: \(error)\n", stderr)
                    }
                    self.micRecorder?.stop()
                    completion()
                }
            }
        }
    }

    private func copySample(_ sampleBuffer: CMSampleBuffer) -> CMSampleBuffer? {
        var copy: CMSampleBuffer?
        let status = CMSampleBufferCreateCopy(
            allocator: kCFAllocatorDefault,
            sampleBuffer: sampleBuffer,
            sampleBufferOut: &copy
        )
        if status != noErr {
            return nil
        }
        return copy
    }

    private func bufferSample(_ sampleBuffer: CMSampleBuffer, type: SCStreamOutputType) -> Bool {
        switch type {
        case .screen:
            if pendingVideo == nil, let copy = copySample(sampleBuffer) {
                pendingVideo = copy
                return true
            }
        case .audio:
            if pendingAudio == nil, let copy = copySample(sampleBuffer) {
                pendingAudio = copy
                return true
            }
        default:
            break
        }
        return false
    }

    private func setupInputsIfNeeded() {
        if !audioOnly, videoInput == nil, let pendingVideo, let format = CMSampleBufferGetFormatDescription(pendingVideo) {
            let videoSettings: [String: Any] = [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: configWidth,
                AVVideoHeightKey: configHeight
            ]
            let input = AVAssetWriterInput(
                mediaType: .video,
                outputSettings: videoSettings,
                sourceFormatHint: format
            )
            input.expectsMediaDataInRealTime = true
            if writer.canAdd(input) {
                writer.add(input)
                videoInput = input
            }
        }

        if withAudio, audioInput == nil, let pendingAudio, let format = CMSampleBufferGetFormatDescription(pendingAudio) {
            let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee
            let sampleRate = asbd?.mSampleRate ?? 48_000
            let channels = Int(asbd?.mChannelsPerFrame ?? 2)
            let audioSettings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: sampleRate,
                AVNumberOfChannelsKey: channels,
                AVEncoderBitRateKey: 192_000
            ]
            let input = AVAssetWriterInput(
                mediaType: .audio,
                outputSettings: audioSettings,
                sourceFormatHint: format
            )
            input.expectsMediaDataInRealTime = true
            if writer.canAdd(input) {
                writer.add(input)
                audioInput = input
            }
        }
    }

    private func startWriterIfReady() {
        if writerStarted {
            return
        }

        setupInputsIfNeeded()

        let hasVideo = audioOnly ? true : (videoInput != nil)
        let hasAudio = !withAudio || audioInput != nil
        guard hasVideo && hasAudio else { return }

        writer.startWriting()
        if writer.status == .failed, let error = writer.error {
            fputs("Writer start failed: \(error)\n", stderr)
            return
        }

        let videoTime = pendingVideo.map { CMSampleBufferGetPresentationTimeStamp($0) } ?? .zero
        let audioTime = pendingAudio.map { CMSampleBufferGetPresentationTimeStamp($0) } ?? .zero
        let startTime = audioOnly ? audioTime : min(videoTime, audioTime)
        writer.startSession(atSourceTime: startTime)
        writerStarted = true

        flushPending()
    }

    private func flushPending() {
        if let pendingVideo, let input = videoInput, input.isReadyForMoreMediaData {
            videoSamples += 1
            if !input.append(pendingVideo), let error = writer.error {
                fputs("Video append failed: \(error)\n", stderr)
            }
            self.pendingVideo = nil
        }
        if let pendingAudio, let input = audioInput, input.isReadyForMoreMediaData {
            audioSamples += 1
            if !input.append(pendingAudio), let error = writer.error {
                fputs("Audio append failed: \(error)\n", stderr)
            }
            self.pendingAudio = nil
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard CMSampleBufferDataIsReady(sampleBuffer) else { return }

        if !started {
            started = true
        }

        if !writerStarted {
            let buffered = bufferSample(sampleBuffer, type: outputType)
            startWriterIfReady()
            if buffered {
                return
            }
        }

        switch outputType {
        case .screen:
            if audioOnly {
                break
            }
            if let input = videoInput, input.isReadyForMoreMediaData {
                videoSamples += 1
                if !input.append(sampleBuffer), let error = writer.error {
                    fputs("Video append failed: \(error)\n", stderr)
                }
            }
        case .audio, .microphone:
            if let input = audioInput, input.isReadyForMoreMediaData {
                audioSamples += 1
                if !input.append(sampleBuffer), let error = writer.error {
                    fputs("Audio append failed: \(error)\n", stderr)
                }
            }
        @unknown default:
            break
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fputs("Capture stopped: \(error)\n", stderr)
        exit(1)
    }
}

@available(macOS 12.3, *)
func run() async throws {
    let args = CommandLine.arguments
    guard let outputIndex = args.firstIndex(of: "--output"),
          args.count > outputIndex + 1 else {
        throw NSError(domain: "Recorder", code: 2, userInfo: [NSLocalizedDescriptionKey: "Usage: record.swift --output <path>"])
    }

    let audioOnly = args.contains("--audio-only")
    let includeMic = args.contains("--include-mic")
    let micOutput: URL?
    if let micIndex = args.firstIndex(of: "--mic-output"),
       args.count > micIndex + 1 {
        micOutput = URL(fileURLWithPath: args[micIndex + 1])
    } else {
        micOutput = nil
    }
    let outputPath = args[outputIndex + 1]
    let metaOutput: URL?
    if let metaIndex = args.firstIndex(of: "--meta"),
       args.count > metaIndex + 1 {
        metaOutput = URL(fileURLWithPath: args[metaIndex + 1])
    } else {
        metaOutput = nil
    }
    let outputURL = URL(fileURLWithPath: outputPath)

    let content = try await SCShareableContent.current
    guard let display = content.displays.first else {
        throw NSError(domain: "Recorder", code: 3, userInfo: [NSLocalizedDescriptionKey: "No display found."])
    }

    if let metaOutput, let info = getDefaultOutputDeviceInfo() {
        let payload: [String: Any] = [
            "outputDeviceName": info.name,
            "outputTransportType": info.transportType,
            "isBuiltinSpeaker": info.isBuiltIn
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted]) {
            try? data.write(to: metaOutput)
        }
    }

    let recorder = try Recorder(
        outputURL: outputURL,
        display: display,
        withAudio: true,
        audioOnly: audioOnly,
        includeMic: includeMic,
        micOutputURL: micOutput
    )

    let stopContinuation = AsyncStream<Void> { continuation in
        var didStop = false
        let stopHandler = {
            guard !didStop else { return }
            didStop = true
            recorder.stop {
                continuation.yield(())
                continuation.finish()
            }
        }

        signal(SIGINT, SIG_IGN)
        signal(SIGTERM, SIG_IGN)

        let sigterm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        sigterm.setEventHandler(handler: stopHandler)
        sigterm.resume()

        let stdinHandle = FileHandle.standardInput
        stdinHandle.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                return
            }
            if let text = String(data: data, encoding: .utf8),
               text.contains("STOP") {
                handle.readabilityHandler = nil
                stopHandler()
            }
        }

        continuation.onTermination = { _ in
            stdinHandle.readabilityHandler = nil
            sigterm.cancel()
        }
    }

    try await recorder.start()
    print("Recording... waiting for stop command.")

    for await _ in stopContinuation {
        break
    }

    print("Saved recording to \(outputURL.path)")
}

if #available(macOS 12.3, *) {
    Task {
        do {
            try await run()
            exit(0)
        } catch {
            fputs("Error: \(error)\n", stderr)
            exit(1)
        }
    }
    RunLoop.main.run()
} else {
    fputs("Error: macOS 12.3+ required.\n", stderr)
    exit(1)
}
