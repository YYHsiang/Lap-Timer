#include "RadioCommands.h"

#include "LapTimer.h"
#include "SerialLog.h"

LapTimer* RadioCommands::sLt_ = nullptr;
void (*RadioCommands::sDio1_)(void) = nullptr;
RadioCommands::Item RadioCommands::sQ_[RadioCommands::kCapacity];
size_t RadioCommands::sHead_ = 0;
size_t RadioCommands::sTail_ = 0;
Threads::Mutex RadioCommands::sMutex_;

void RadioCommands::begin(LapTimer* lt, void (*dio1Callback)(void)) {
    sLt_ = lt;
    sDio1_ = dio1Callback;
    sHead_ = sTail_ = 0;
}

bool RadioCommands::pushInit() {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_].type = Type::Init;
    sQ_[sHead_].len = 0;
    sQ_[sHead_].rep = 0;
    sQ_[sHead_].stamp = false;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushPing(uint8_t payloadLen, uint8_t rounds, bool stamp) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_].type = Type::Ping;
    sQ_[sHead_].len = payloadLen;
    sQ_[sHead_].rep = rounds;
    sQ_[sHead_].stamp = stamp;
    sHead_ = next;
    return true;
}

void RadioCommands::drainAll() {
    for (;;) {
        Item it;
        {
            Threads::Scope lock(sMutex_);
            if (sTail_ == sHead_) {
                return;
            }
            it = sQ_[sTail_];
            sTail_ = (sTail_ + 1) % kCapacity;
        }
        if (sLt_ == nullptr || sDio1_ == nullptr) {
            continue;
        }
        if (it.type == Type::Init) {
            (void)sLt_->initRadioWithRetries();
        } else if (it.type == Type::Ping) {
            sLt_->PingInit(sDio1_, it.len, it.rep, it.stamp);
        }
    }
}
