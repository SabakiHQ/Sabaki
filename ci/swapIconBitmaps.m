// swapIconBitmaps <icon.car> <legacy.car>
//
// Replaces the app icon bitmaps in icon.car with those of legacy.car and leaves
// the layered icon alone. No public tool can do this, so it uses CoreUI, the
// private framework behind assetutil.
#import <Foundation/Foundation.h>
#import <dlfcn.h>

@interface AssetStorage : NSObject
- (instancetype)initWithPath:(NSString *)path;
- (instancetype)initWithPath:(NSString *)path forWriting:(BOOL)writing;
- (NSData *)keyFormatData;
- (void)enumerateKeysAndObjectsUsingBlock:
    (void (^)(const uint16_t *key, NSData *asset))block;
- (void)removeAssetForKey:(NSData *)key;
- (BOOL)setAsset:(NSData *)asset forKey:(NSData *)key;
- (BOOL)writeToDiskAndCompact:(BOOL)compact;
@end

enum { TokenElement = 1, TokenPart = 2 };
enum { ElementPackedImages = 9 };
enum { PartIconSizes = 218, PartIconBitmap = 220 };
enum { LayoutInPackedImage = 1003 };

static void fail(NSString *message) {
  fprintf(stderr, "swapIconBitmaps: %s\n", message.UTF8String);
  exit(1);
}

// Enumeration yields zero-terminated {token, value} pairs.
static uint16_t valueOf(const uint16_t *key, uint16_t token) {
  for (; key[0]; key += 2)
    if (key[0] == token) return key[1];
  return 0;
}

// Reading and writing single assets takes the values in key format order.
static NSData *packKey(const uint16_t *key, AssetStorage *storage) {
  const uint32_t *format = storage.keyFormatData.bytes;
  uint32_t count = format[2];
  NSMutableData *packed = [NSMutableData dataWithLength:count * 2];

  for (; key[0]; key += 2) {
    uint32_t i = 0;
    while (i < count && format[3 + i] != key[0]) i++;
    if (i < count)
      ((uint16_t *)packed.mutableBytes)[i] = key[1];
    else if (key[1])
      fail([NSString stringWithFormat:@"no key token %d", key[0]]);
  }

  return packed;
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc != 3) fail(@"expected two .car files");
    dlopen("/System/Library/PrivateFrameworks/CoreUI.framework/CoreUI",
           RTLD_NOW);
    Class Reader = NSClassFromString(@"CUICommonAssetStorage");
    Class Writer = NSClassFromString(@"CUIMutableCommonAssetStorage");
    AssetStorage *icon = [[Reader alloc] initWithPath:@(argv[1])];
    AssetStorage *legacy = [[Reader alloc] initWithPath:@(argv[2])];
    AssetStorage *output = [[Writer alloc] initWithPath:@(argv[1])
                                             forWriting:YES];
    if (!icon || !legacy || !output) fail(@"cannot open the .car files");

    [icon enumerateKeysAndObjectsUsingBlock:^(const uint16_t *key, NSData *asset) {
      uint16_t part = valueOf(key, TokenPart);

      if (part == PartIconSizes || part == PartIconBitmap ||
          valueOf(key, TokenElement) == ElementPackedImages)
        [output removeAssetForKey:packKey(key, output)];
      else if (((const uint16_t *)asset.bytes)[18] == LayoutInPackedImage)
        fail(@"a layer of the icon is stored in the packed images");
    }];

    [legacy enumerateKeysAndObjectsUsingBlock:^(const uint16_t *key, NSData *asset) {
      if (![output setAsset:[asset copy] forKey:packKey(key, output)])
        fail(@"cannot add a bitmap");
    }];

    if (![output writeToDiskAndCompact:YES]) fail(@"cannot write the .car file");
  }
}
