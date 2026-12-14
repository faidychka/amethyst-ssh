require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'AmethystCore'
  s.version = package['version']
  s.summary = 'Amethyst SSH native core bridge'
  s.license = 'MIT'
  s.homepage = 'https://amethyst.space'
  s.author = 'Amethyst SSH'
  s.source = { :git => 'https://example.com/amethyst.git', :tag => s.version.to_s }
  s.source_files = 'ios/Plugin/**/*.{swift,h,m}'
  s.ios.deployment_target = '14.0'
  s.dependency 'Capacitor'
  s.swift_version = '5.1'

  # Go-ядро: C-архив, который собирает CI (go build -buildmode=c-archive -tags mobile).
  s.vendored_libraries = 'ios/libamethyst.a'
  s.preserve_paths = 'ios/libamethyst.a', 'ios/libamethyst.h'
  # Go-рантайму на iOS нужны эти фреймворки и resolv.
  s.frameworks = 'Security', 'CoreFoundation'
  s.libraries = 'resolv'
end
