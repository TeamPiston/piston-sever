import {
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { User } from '../../user/entities/user.entity';
import { Artwork } from './artwork.entity';

/** 작품 좋아요. 사용자당 작품 하나에 한 번. 작품이나 사용자가 지워지면 같이 지워진다. */
@Entity('artwork_likes')
export class ArtworkLike {
  @PrimaryColumn({ name: 'artwork_id', type: 'bigint' })
  artworkId: string;

  @PrimaryColumn({ name: 'user_id', type: 'bigint' })
  userId: string;

  @ManyToOne(() => Artwork, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'artwork_id' })
  artwork: Artwork;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
