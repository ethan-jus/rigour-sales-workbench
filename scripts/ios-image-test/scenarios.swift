for i in 0..<10000 {
    let target = UniNativeViewElement()
    weak var weakView: WorkImageView?
    var late: Completion?
    do {
        let v = WorkImageView()
        weakView = v
        v.failureTarget = target
        v.display("https://example.invalid/first", "aspectFit", false)
        assert(v.contentMode == .scaleAspectFit)
        v.display("https://example.invalid/second", "aspectFill", false)
        assert(v.contentMode == .scaleAspectFill)
        let first = v.requests[0], second = v.requests[1]
        if i%2==0 { first(nil,nil,0,nil) }
        second(UIImage("new"),nil,0,nil)
        first(UIImage("old"),nil,0,nil)
        assert(v.image?.value == "new" && target.errors == 0)
        v.display("https://example.invalid/fail", "scaleToFill", false)
        v.requests[2](nil,nil,0,nil)
        assert(target.errors == 1 && v.image == nil && v.contentMode == .scaleToFill)
        v.display("https://example.invalid/late", "aspectFit", false)
        late = v.requests[3]
        v.dispose()
        assert(v.cancels == 5 && v.failureTarget == nil)
        late?(UIImage("late"),nil,0,nil)
        late?(nil,nil,0,nil)
        assert(v.image == nil && target.errors == 1)
    }
    assert(weakView == nil)
    late?(UIImage("late"),nil,0,nil)
}
print("PASS 10000 image view lifecycles, mock UIKit/SDWebImage")
